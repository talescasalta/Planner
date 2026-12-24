import type { PageServerLoad, Actions } from './$types';
import { getUserHouseholdId, attachPayerProfiles } from '$lib/server/household';
import { supabaseAdmin } from '$lib/server/supabase';
import { logInternalError } from '$lib/server/errors';
import {
	READABLE_ACCESS_EMBED,
	canEditTransaction,
	filterByReadableAccess,
	updateTransactionForHousehold,
	validateTransactionRelations
} from '$lib/server/access';
import { learnFromTransactionAdjustment } from '$lib/server/learning';
import { filterCategoriesForUser } from '$lib/server/gabarito';
import { loadUserCategoryExclusions } from '$lib/server/categories';
import { classifyTransactions } from '$lib/server/classifier';
import { checkPersistentRateLimit } from '$lib/server/rate-limit';
import {
	LLM_RATE_LIMIT,
	LLM_RATE_LIMIT_MESSAGE
} from '$lib/server/request-guards';
import { fail } from '@sveltejs/kit';

// Four LLM batches at most, so one press fits in a single request.
const MAX_CLASSIFY_ROWS = 100;

function readReviewClassification(formData: FormData) {
	const categoryId = String(formData.get('category_id') ?? '') || null;
	return {
		transactionId: String(formData.get('transaction_id') ?? ''),
		categoryId,
		subcategoryId: categoryId
			? String(formData.get('subcategory_id') ?? '') || null
			: null,
		ownerProfileId: String(formData.get('owner_profile_id') ?? '') || null
	};
}

function classifyOutcome(
	results: Awaited<ReturnType<typeof classifyTransactions>>
) {
	const failed = results.filter((row) => row.failed).length;
	if (results.length > 0 && failed === results.length)
		return fail(502, {
			success: false,
			message:
				'A IA não respondeu. Verifique a chave do provedor ou tente mais tarde.'
		});
	const settled = results.filter((row) => !row.needs_review).length;
	return {
		success: true,
		message: `${settled} de ${results.length} transações classificadas; o restante continua para revisão.`
	};
}

export const load: PageServerLoad = async ({
	locals: { supabase, safeGetSession }
}) => {
	const { user } = await safeGetSession();
	if (!user) return { transactions: [], categories: [], profiles: [] };

	const householdId = await getUserHouseholdId(supabase, user.id);
	if (!householdId) return { transactions: [], categories: [], profiles: [] };
	const { data: transactions } = await filterByReadableAccess(
		supabaseAdmin
			.from('transactions')
			.select(
				`
			*,
			${READABLE_ACCESS_EMBED},
			category:categories!transactions_category_id_fkey ( id, name ),
			subcategory:categories!transactions_subcategory_id_fkey ( id, name ),
			owner_profile:financial_profiles ( id, name )
		`
			)
			.eq('household_id', householdId),
		user.id
	)
		.eq('review_status', 'needs_review')
		.order('date', { ascending: false })
		.limit(200);

	const enriched = await attachPayerProfiles(transactions ?? []);

	const selectedCategoryIds = new Set(
		enriched
			.flatMap((tx) => [tx.category_id, tx.subcategory_id])
			.filter((id): id is string => !!id)
	);

	const [
		{ data: cats },
		{ data: profs },
		{ data: household },
		excludedCategoryIds
	] = await Promise.all([
		supabaseAdmin
			.from('categories')
			.select(
				'id, name, parent_id, created_by_user_id, is_default, created_at, household_id'
			)
			.eq('household_id', householdId)
			.order('name'),
		supabaseAdmin
			.from('financial_profiles')
			.select('id, household_id, user_id, name, type, created_at')
			.eq('household_id', householdId)
			.order('type', { ascending: false })
			.order('name'),
		supabaseAdmin
			.from('households')
			.select('id, name')
			.eq('id', householdId)
			.single(),
		loadUserCategoryExclusions(supabaseAdmin, householdId, user.id)
	]);
	const assignmentProfiles = (profs ?? [])
		.filter((p) => p.type === 'shared' || !!p.user_id)
		.map((p) =>
			p.type === 'shared' ? { ...p, name: household?.name ?? p.name } : p
		);

	return {
		transactions: enriched,
		categories: filterCategoriesForUser(
			cats ?? [],
			user.id,
			excludedCategoryIds,
			selectedCategoryIds
		),
		profiles: assignmentProfiles
	};
};

export const actions: Actions = {
	// Runs the automatic classification again over what still has no category:
	// an import whose LLM call failed cannot be repeated, its rows already exist.
	classify: async ({ locals: { supabase, safeGetSession } }) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId)
			return fail(400, { success: false, message: 'Sem grupo' });

		// Rows someone categorized or marked (transfer, redemption) keep that
		// work. Least recently touched first, so rows the AI could not place do
		// not hold back the others on the next press.
		const { data: pending, error } = await filterByReadableAccess(
			supabase
				.from('transactions')
				.select(`id, ${READABLE_ACCESS_EMBED}`)
				.eq('household_id', householdId),
			user.id,
			{ canEdit: true }
		)
			.eq('review_status', 'needs_review')
			.eq('is_transfer', false)
			.is('category_id', null)
			.is('financial_treatment_override', null)
			.order('updated_at', { ascending: true })
			.limit(MAX_CLASSIFY_ROWS);
		if (error)
			return fail(500, {
				success: false,
				message: logInternalError('app/review/classify', error)
			});
		if (!pending?.length)
			return { success: true, message: 'Nada pendente para classificar.' };

		if (
			!(await checkPersistentRateLimit(supabaseAdmin, user.id, LLM_RATE_LIMIT))
		)
			return fail(429, { success: false, message: LLM_RATE_LIMIT_MESSAGE });

		try {
			const results = await classifyTransactions(
				supabase,
				householdId,
				pending.map((row) => row.id),
				user.id
			);
			return classifyOutcome(results);
		} catch (cause) {
			return fail(500, {
				success: false,
				message: logInternalError('app/review/classify', cause)
			});
		}
	},

	confirm: async ({ request, locals: { supabase, safeGetSession } }) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const formData = await request.formData();
		const { transactionId, categoryId, subcategoryId, ownerProfileId } =
			readReviewClassification(formData);

		if (!transactionId)
			return fail(400, { success: false, message: 'ID da transação ausente' });

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId)
			return fail(400, { success: false, message: 'Sem grupo' });

		const editable = await canEditTransaction(supabase, transactionId, user.id);
		if (!editable) {
			return fail(403, {
				success: false,
				message: 'Voce nao tem permissao para editar esta transacao.'
			});
		}

		const relationError = await validateTransactionRelations(
			supabase,
			householdId,
			{
				category_id: categoryId,
				subcategory_id: subcategoryId,
				owner_profile_id: ownerProfileId
			},
			user.id
		);
		if (relationError) {
			return fail(400, { success: false, message: relationError });
		}

		const { error: updateError } = await updateTransactionForHousehold(
			supabase,
			transactionId,
			householdId,
			{
				category_id: categoryId,
				subcategory_id: subcategoryId,
				owner_profile_id: ownerProfileId,
				review_status: 'confirmed',
				updated_at: new Date().toISOString()
			}
		);

		if (updateError) {
			return fail(500, {
				success: false,
				message: logInternalError('app/review', updateError)
			});
		}

		await learnFromTransactionAdjustment(supabaseAdmin, {
			householdId,
			userId: user.id,
			transactionId,
			categoryId,
			subcategoryId,
			ownerProfileId
		});

		return { success: true };
	}
};
