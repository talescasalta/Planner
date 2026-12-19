import type { PageServerLoad, Actions } from './$types';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/types/database';
import { getUserHouseholdId } from '$lib/server/household';
import { supabaseAdmin } from '$lib/server/supabase';
import { logInternalError } from '$lib/server/errors';
import {
	READABLE_ACCESS_EMBED,
	filterByReadableAccess,
	validateTransactionRelations
} from '$lib/server/access';
import { learnFromTransactionAdjustment } from '$lib/server/learning';
import { loadCategoriesForUser } from '$lib/server/categories';
import { isIsoMonth } from '$lib/server/request-guards';
import { fail, redirect } from '@sveltejs/kit';
import { appendFilters } from '$lib/server/transactions/filters';
import {
	emptyTransactionList,
	loadTransactionList
} from '$lib/server/transactions/list';
import {
	bulkRelationPatch,
	hasClassificationChange,
	planBulkClassification,
	readBulkClassificationSelection,
	readClassificationRows,
	readNewSubcategoryForm,
	singleClassificationPatch,
	type BulkClassificationSelection
} from '$lib/server/transactions/classification';

async function getEditableTransactionIds(
	userSupabase: SupabaseClient<Database>,
	userId: string,
	transactionIds: string[]
): Promise<Set<string>> {
	if (transactionIds.length === 0) return new Set();
	const { data } = await userSupabase
		.from('transaction_access')
		.select('transaction_id')
		.eq('user_id', userId)
		.eq('can_edit', true)
		.in('transaction_id', transactionIds);
	return new Set((data ?? []).map((row) => row.transaction_id));
}

type SingleRowEvent = {
	request: Request;
	locals: Pick<App.Locals, 'supabase' | 'safeGetSession'>;
};

// The single-row actions differ only in which columns they write. Everything
// around that -- authentication, resolving the household, checking edit
// permission, and scoping the write by household so a guessed id from another
// household cannot be touched -- is identical, so it lives here once.
async function updateOwnTransaction(
	{ request, locals: { supabase, safeGetSession } }: SingleRowEvent,
	buildPatch: (formData: FormData) => Record<string, unknown>
) {
	const { user } = await safeGetSession();
	if (!user) return fail(401, { success: false, message: 'Não autenticado' });

	const formData = await request.formData();
	const transactionId = String(formData.get('transaction_id') ?? '').trim();
	if (!transactionId)
		return fail(400, { success: false, message: 'Transação inválida' });

	const householdId = await getUserHouseholdId(supabase, user.id);
	if (!householdId)
		return fail(400, {
			success: false,
			message: 'Usuário não pertence a um grupo'
		});

	const editableSet = await getEditableTransactionIds(supabase, user.id, [
		transactionId
	]);
	if (!editableSet.has(transactionId)) {
		return fail(403, {
			success: false,
			message: 'Sem permissão para editar essa transação'
		});
	}

	const { error } = await supabaseAdmin
		.from('transactions')
		.update({
			...buildPatch(formData),
			updated_at: new Date().toISOString()
		})
		.eq('id', transactionId)
		.eq('household_id', householdId);

	if (error)
		return fail(500, {
			success: false,
			message: logInternalError('app/transactions', error)
		});
	return { success: true };
}

function redirectToTransactionList(
	formData: FormData,
	month: string,
	page: string
): never {
	const params = new URLSearchParams();
	if (month) params.set('month', month);
	if (page && page !== '0') params.set('page', page);
	appendFilters(params, formData);
	const query = params.toString();
	redirect(303, `/app/transactions${query ? `?${query}` : ''}`);
}

function selectedTransactionIds(formData: FormData) {
	return Array.from(
		new Set(
			formData
				.getAll('transaction_id')
				.map((value) => String(value).trim())
				.filter(Boolean)
		)
	);
}

async function learnBulkAdjustment(
	selection: BulkClassificationSelection,
	ownerProfileId: string | null,
	householdId: string,
	userId: string,
	transactionId: string
) {
	if (!selection.applyCategory || !selection.categoryId) return;
	await learnFromTransactionAdjustment(supabaseAdmin, {
		householdId,
		userId,
		transactionId,
		categoryId: selection.categoryId,
		subcategoryId: selection.subcategoryId ?? null,
		ownerProfileId
	});
}

async function resolveSubcategory(
	categories: Awaited<ReturnType<typeof loadCategoriesForUser>>,
	householdId: string,
	userId: string,
	parentId: string,
	name: string
) {
	const existing = categories.find(
		(category) =>
			category.parent_id === parentId &&
			category.name.toLocaleLowerCase('pt-BR') ===
				name.toLocaleLowerCase('pt-BR')
	);
	if (existing)
		return { id: existing.id, message: 'Subcategoria já existia', error: null };
	const { data, error } = await supabaseAdmin
		.from('categories')
		.insert({
			household_id: householdId,
			name,
			parent_id: parentId,
			created_by_user_id: userId,
			is_default: false
		})
		.select('id')
		.single();
	return {
		id: data?.id ?? null,
		message: 'Subcategoria criada',
		error: error?.message ?? (data ? null : 'Erro ao criar subcategoria')
	};
}

export const load: PageServerLoad = async ({
	url,
	locals: { supabase, safeGetSession }
}) => {
	const { user } = await safeGetSession();
	if (!user) {
		return emptyTransactionList();
	}

	const householdId = await getUserHouseholdId(supabase, user.id);
	if (!householdId) {
		return emptyTransactionList();
	}

	return loadTransactionList(supabase, householdId, user.id, url);
};

export const actions: Actions = {
	update_single_classification: async ({
		request,
		locals: { supabase, safeGetSession }
	}) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const formData = await request.formData();
		const transactionId = String(formData.get('transaction_id') ?? '').trim();

		if (!transactionId) {
			return fail(400, { success: false, message: 'Transação inválida' });
		}

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId)
			return fail(400, {
				success: false,
				message: 'Usuário não pertence a um grupo'
			});

		const [editableSet, { data: existing, error: loadError }] =
			await Promise.all([
				getEditableTransactionIds(supabase, user.id, [transactionId]),
				supabaseAdmin
					.from('transactions')
					.select(
						'id, category_id, subcategory_id, owner_profile_id, financial_treatment_override'
					)
					.eq('household_id', householdId)
					.eq('id', transactionId)
					.single()
			]);

		if (loadError || !existing) {
			return fail(404, { success: false, message: 'Transação não encontrada' });
		}

		if (!editableSet.has(transactionId)) {
			return fail(403, {
				success: false,
				message: 'Sem permissão para editar essa transação'
			});
		}

		const {
			classification: {
				categoryId,
				subcategoryId,
				ownerProfileId,
				month,
				page
			},
			patch,
			changed
		} = singleClassificationPatch(formData, existing);

		const relationError = await validateTransactionRelations(
			supabase,
			householdId,
			patch,
			user.id
		);
		if (relationError) {
			return fail(400, { success: false, message: relationError });
		}

		if (changed) {
			const { error } = await supabaseAdmin
				.from('transactions')
				.update(patch)
				.eq('id', transactionId)
				.eq('household_id', householdId);

			if (error)
				return fail(500, {
					success: false,
					message: logInternalError('app/transactions', error)
				});

			await learnFromTransactionAdjustment(supabaseAdmin, {
				householdId,
				userId: user.id,
				transactionId,
				categoryId,
				subcategoryId,
				ownerProfileId
			});
		}

		redirectToTransactionList(formData, month, page);
	},

	confirm_single: async ({ request, locals: { supabase, safeGetSession } }) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const formData = await request.formData();
		const transactionId = String(formData.get('transaction_id') ?? '').trim();
		if (!transactionId)
			return fail(400, { success: false, message: 'Transação inválida' });

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId)
			return fail(400, {
				success: false,
				message: 'Usuário não pertence a um grupo'
			});

		const editableSet = await getEditableTransactionIds(supabase, user.id, [
			transactionId
		]);
		if (!editableSet.has(transactionId)) {
			return fail(403, {
				success: false,
				message: 'Sem permissão para editar essa transação'
			});
		}

		const { data: confirmed, error } = await supabaseAdmin
			.from('transactions')
			.update({
				review_status: 'confirmed',
				updated_at: new Date().toISOString()
			})
			.eq('id', transactionId)
			.eq('household_id', householdId)
			.select('category_id, subcategory_id, owner_profile_id')
			.maybeSingle();

		if (error)
			return fail(500, {
				success: false,
				message: logInternalError('app/transactions', error)
			});

		// Confirming a suggested classification endorses it: reinforce (or
		// create) the user's rule so this merchant stops asking for review
		// after enough confirmations. Confirmation mode never overwrites an
		// existing rule that disagrees.
		if (confirmed?.category_id) {
			await learnFromTransactionAdjustment(
				supabaseAdmin,
				{
					householdId,
					userId: user.id,
					transactionId,
					categoryId: confirmed.category_id,
					subcategoryId: confirmed.subcategory_id,
					ownerProfileId: confirmed.owner_profile_id
				},
				'confirmation'
			);
		}
		return { success: true };
	},

	ignore_single: (event) =>
		updateOwnTransaction(event, () => ({
			review_status: 'ignored',
			classification_method: 'manual'
		})),

	// Marks a row as money moved between accounts the household already owns,
	// or takes the mark back. The row stays listed and classifiable; it just
	// stops counting toward expenses, credits and balance.
	toggle_transfer: (event) =>
		updateOwnTransaction(event, (formData) => ({
			is_transfer: String(formData.get('is_transfer') ?? '') === 'true'
		})),

	restore_single: (event) =>
		updateOwnTransaction(event, () => ({ review_status: 'needs_review' })),

	create_subcategory: async ({
		request,
		locals: { supabase, safeGetSession }
	}) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const formData = await request.formData();
		const { transactionId, parentId, name, ownerProfileId } =
			readNewSubcategoryForm(formData);
		if (!transactionId || !parentId || !name) {
			return fail(400, {
				success: false,
				message: 'Informe categoria e nome da subcategoria'
			});
		}

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId)
			return fail(400, {
				success: false,
				message: 'Usuário não pertence a um grupo'
			});

		const editableSet = await getEditableTransactionIds(supabase, user.id, [
			transactionId
		]);
		if (!editableSet.has(transactionId)) {
			return fail(403, {
				success: false,
				message: 'Sem permissão para editar essa transação'
			});
		}

		const visibleCategories = await loadCategoriesForUser(
			supabaseAdmin,
			householdId,
			user.id
		);
		const parent = visibleCategories.find(
			(category) => category.id === parentId && !category.parent_id
		);
		if (!parent)
			return fail(400, { success: false, message: 'Categoria pai inválida' });

		const resolved = await resolveSubcategory(
			visibleCategories,
			householdId,
			user.id,
			parentId,
			name
		);
		if (resolved.error || !resolved.id)
			return fail(500, { success: false, message: resolved.error });
		const subcategoryId = resolved.id;

		const patch = {
			category_id: parentId,
			subcategory_id: subcategoryId,
			owner_profile_id: ownerProfileId,
			review_status: 'confirmed',
			updated_at: new Date().toISOString()
		};

		const relationError = await validateTransactionRelations(
			supabase,
			householdId,
			patch,
			user.id
		);
		if (relationError) {
			return fail(400, { success: false, message: relationError });
		}

		const { error: updateError } = await supabaseAdmin
			.from('transactions')
			.update(patch)
			.eq('id', transactionId)
			.eq('household_id', householdId);

		if (updateError)
			return fail(500, {
				success: false,
				message: logInternalError('app/transactions', updateError)
			});

		await learnFromTransactionAdjustment(supabaseAdmin, {
			householdId,
			userId: user.id,
			transactionId,
			categoryId: parentId,
			subcategoryId,
			ownerProfileId
		});

		return {
			success: true,
			message: resolved.message,
			createdSubcategoryId: subcategoryId,
			parentId,
			transactionId
		};
	},

	update_classification: async ({
		request,
		locals: { supabase, safeGetSession }
	}) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const formData = await request.formData();
		const rows = readClassificationRows(formData);
		if (!rows) {
			return fail(400, { success: false, message: 'Dados incompletos' });
		}
		const { transactionIds, categoryIds, subcategoryIds, ownerProfileIds } =
			rows;

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId)
			return fail(400, {
				success: false,
				message: 'Usuário não pertence a um grupo'
			});

		const [editableSet, { data: existingRows }] = await Promise.all([
			getEditableTransactionIds(supabase, user.id, transactionIds),
			supabaseAdmin
				.from('transactions')
				.select('id, category_id, subcategory_id, owner_profile_id')
				.eq('household_id', householdId)
				.in('id', transactionIds)
		]);

		const existingById = new Map(
			(existingRows ?? []).map((row) => [row.id, row])
		);
		const now = new Date().toISOString();
		let updated = 0;

		for (let i = 0; i < transactionIds.length; i += 1) {
			const transactionId = transactionIds[i];
			if (!editableSet.has(transactionId)) {
				return fail(403, {
					success: false,
					message: 'Sem permissão para uma ou mais transações'
				});
			}

			const categoryId = categoryIds[i];
			const subcategoryId = categoryId ? subcategoryIds[i] : null;
			const ownerProfileId = ownerProfileIds[i];
			const existing = existingById.get(transactionId);
			if (!existing) {
				return fail(404, {
					success: false,
					message: 'Transação não encontrada'
				});
			}

			if (
				!hasClassificationChange(existing, {
					category_id: categoryId,
					subcategory_id: subcategoryId,
					owner_profile_id: ownerProfileId
				})
			)
				continue;

			const patch = {
				category_id: categoryId,
				subcategory_id: subcategoryId,
				owner_profile_id: ownerProfileId,
				review_status: 'confirmed',
				updated_at: now
			};

			const relationError = await validateTransactionRelations(
				supabase,
				householdId,
				patch,
				user.id
			);
			if (relationError) {
				return fail(400, { success: false, message: relationError });
			}

			const { error } = await supabaseAdmin
				.from('transactions')
				.update(patch)
				.eq('id', transactionId)
				.eq('household_id', householdId);

			if (error)
				return fail(500, {
					success: false,
					message: logInternalError('app/transactions', error)
				});

			await learnFromTransactionAdjustment(supabaseAdmin, {
				householdId,
				userId: user.id,
				transactionId,
				categoryId,
				subcategoryId,
				ownerProfileId
			});
			updated += 1;
		}

		return { success: true, message: `${updated} transações atualizadas` };
	},

	bulk_apply_classification: async ({
		request,
		locals: { supabase, safeGetSession }
	}) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const formData = await request.formData();
		const transactionIds = selectedTransactionIds(formData);
		if (transactionIds.length === 0) {
			return fail(400, {
				success: false,
				message: 'Selecione ao menos uma transação'
			});
		}

		// Each control uses the '__keep__' sentinel to mean "leave untouched", so
		// the user can apply only a category, only an assignment, or both.
		const selection = readBulkClassificationSelection(formData);
		if ('error' in selection)
			return fail(400, { success: false, message: selection.error });

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId)
			return fail(400, {
				success: false,
				message: 'Usuário não pertence a um grupo'
			});

		// The relation values are identical for every selected row, so validate once.
		const relationError = await validateTransactionRelations(
			supabase,
			householdId,
			bulkRelationPatch(selection),
			user.id
		);
		if (relationError)
			return fail(400, { success: false, message: relationError });

		const [editableSet, { data: existingRows }] = await Promise.all([
			getEditableTransactionIds(supabase, user.id, transactionIds),
			supabaseAdmin
				.from('transactions')
				.select(
					'id, category_id, subcategory_id, owner_profile_id, financial_treatment_override'
				)
				.eq('household_id', householdId)
				.in('id', transactionIds)
		]);

		if (editableSet.size !== transactionIds.length) {
			return fail(403, {
				success: false,
				message: 'Sem permissão para uma ou mais transações'
			});
		}

		const existingById = new Map(
			(existingRows ?? []).map((row) => [row.id, row])
		);
		const now = new Date().toISOString();
		let updated = 0;

		for (const transactionId of transactionIds) {
			const existing = existingById.get(transactionId);
			if (!existing)
				return fail(404, {
					success: false,
					message: 'Transação não encontrada'
				});

			const plan = planBulkClassification(existing, selection, now);
			if (!plan) continue;

			const { error } = await supabaseAdmin
				.from('transactions')
				.update(plan.patch)
				.eq('id', transactionId)
				.eq('household_id', householdId);
			if (error)
				return fail(500, {
					success: false,
					message: logInternalError('app/transactions', error)
				});

			await learnBulkAdjustment(
				selection,
				plan.ownerProfileId,
				householdId,
				user.id,
				transactionId
			);

			updated += 1;
		}

		return { success: true, message: `${updated} transações atualizadas` };
	},

	delete_selected: async ({
		request,
		url,
		locals: { supabase, safeGetSession }
	}) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const formData = await request.formData();
		const transactionIds = selectedTransactionIds(formData);
		const month = String(formData.get('month') ?? '').trim();
		const page = String(formData.get('page') ?? '').trim();
		if (transactionIds.length === 0)
			return fail(400, {
				success: false,
				message: 'Selecione ao menos uma transação'
			});

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId)
			return fail(400, {
				success: false,
				message: 'Usuário não pertence a um grupo'
			});

		const editableSet = await getEditableTransactionIds(
			supabase,
			user.id,
			transactionIds
		);
		if (editableSet.size !== transactionIds.length) {
			return fail(403, {
				success: false,
				message: 'Sem permissão para uma ou mais transações'
			});
		}

		const { error } = await supabaseAdmin
			.from('transactions')
			.delete()
			.eq('household_id', householdId)
			.in('id', transactionIds);
		if (error)
			return fail(500, {
				success: false,
				message: logInternalError('app/transactions', error)
			});

		const params = new URLSearchParams();
		if (month) params.set('month', month);
		if (page && page !== '0') params.set('page', page);
		appendFilters(params, formData);
		const query = params.toString();
		redirect(303, `/app/transactions${query ? `?${query}` : url.search}`);
	},

	delete_month: async ({ request, locals: { supabase, safeGetSession } }) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const formData = await request.formData();
		const referenceMonth = String(formData.get('reference_month') ?? '').trim();
		if (!isIsoMonth(referenceMonth)) {
			return fail(400, { success: false, message: 'Mês inválido' });
		}

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId)
			return fail(400, {
				success: false,
				message: 'Usuário não pertence a um grupo'
			});

		// Counted instead of listed: sending every id of a busy month in the
		// URL is what took the transaction pages down past ~600 rows (see
		// filterByReadableAccess). The editable count goes through the user's
		// own client, so RLS and the access join both apply.
		const [total, editable] = await Promise.all([
			supabaseAdmin
				.from('transactions')
				.select('id', { count: 'exact', head: true })
				.eq('household_id', householdId)
				.eq('reference_month', referenceMonth),
			filterByReadableAccess(
				supabase
					.from('transactions')
					.select(`id, ${READABLE_ACCESS_EMBED}`, {
						count: 'exact',
						head: true
					})
					.eq('household_id', householdId)
					.eq('reference_month', referenceMonth),
				user.id,
				{ canEdit: true }
			)
		]);
		const countError = total.error ?? editable.error;
		if (countError)
			return fail(500, {
				success: false,
				message: logInternalError('app/transactions', countError)
			});

		if (!total.count)
			return fail(404, {
				success: false,
				message: 'Nenhuma transação nesse mês'
			});

		if (editable.count !== total.count) {
			return fail(403, {
				success: false,
				message: 'Sem permissão para apagar todas as transações desse mês'
			});
		}

		// Deleted with the user's client: a row added to the month after the
		// count is still subject to the delete policy (edit access).
		const { error } = await supabase
			.from('transactions')
			.delete()
			.eq('household_id', householdId)
			.eq('reference_month', referenceMonth);
		if (error)
			return fail(500, {
				success: false,
				message: logInternalError('app/transactions', error)
			});

		const params = new URLSearchParams();
		appendFilters(params, formData);
		const query = params.toString();
		redirect(303, `/app/transactions${query ? `?${query}` : ''}`);
	}
};
