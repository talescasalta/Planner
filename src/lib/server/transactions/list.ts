import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/types/database';
import type { FinancialTreatment } from '$lib/types/app';
import { supabaseAdmin } from '$lib/server/supabase';
import { attachPayerProfiles } from '$lib/server/household';
import {
	READABLE_ACCESS_EMBED,
	filterByReadableAccess
} from '$lib/server/access';
import { filterCategoriesForUser } from '$lib/server/gabarito';
import { loadUserCategoryExclusions } from '$lib/server/categories';
import { selectAllStrict } from '$lib/server/supabase-paging';
import { loadAccountNames } from '$lib/server/accounts';
import {
	financialFlowKind,
	flowMatchesFilter,
	summarizeFinancialFlows,
	type FlowFilter
} from '$lib/server/financial-treatment';
import { matchesSearch } from '$lib/transaction-search';
import {
	ALL_FILTERS,
	ALL_MONTHS,
	applyTransactionQueryFilters,
	readFilters,
	sortByAmount
} from './filters';

const PAGE_SIZE = 100;

type ClassificationSuggestionLike = {
	category?: unknown;
	subcategory?: unknown;
};

type TransactionWithDisplay = {
	category?: {
		name: string | null;
		parent_id?: string | null;
		financial_treatment?: FinancialTreatment | null;
	} | null;
	subcategory?: {
		name: string | null;
		parent_id?: string | null;
		financial_treatment?: FinancialTreatment | null;
	} | null;
	category_id?: string | null;
	subcategory_id?: string | null;
	financial_treatment_override?: FinancialTreatment | null;
	classification_suggestion?: ClassificationSuggestionLike | null;
};

type LoadedTransaction = TransactionWithDisplay & {
	id: string;
	amount: number;
	date: string;
	created_at: string;
	reference_month: string | null;
	review_status: string;
	is_transfer: boolean;
	financial_treatment_override?: FinancialTreatment | null;
	paid_by_user_id: string | null;
	source_type: string | null;
	category_id: string | null;
	subcategory_id: string | null;
	owner_profile_id: string | null;
};

export function emptyTransactionList() {
	return {
		transactions: [],
		categories: [],
		profiles: [],
		monthOptions: [],
		selectedMonth: '',
		accounts: [],
		filters: {
			sourceType: ALL_FILTERS,
			account: ALL_FILTERS,
			profileId: '',
			categoryId: '',
			subcategoryId: '',
			status: ALL_FILTERS,
			direction: ALL_FILTERS,
			flow: ALL_FILTERS
		},
		page: 0,
		pageSize: PAGE_SIZE,
		hasMore: false,
		summary: {
			count: 0,
			expenses: 0,
			credits: 0,
			balance: 0,
			contributions: 0,
			redemptions: 0,
			transfers: 0
		}
	};
}

function monthFromDate(date: string | null | undefined): string {
	return date?.slice(0, 7) ?? '';
}

function suggestionText(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function classificationDisplaySource(
	hasSavedClassification: boolean,
	hasSuggestion: boolean
) {
	if (hasSavedClassification) return 'saved';
	return hasSuggestion ? 'suggestion' : 'empty';
}

function withClassificationDisplay<T extends TransactionWithDisplay>(
	transaction: T
) {
	const suggestedCategory = suggestionText(
		transaction.classification_suggestion?.category
	);
	const suggestedSubcategory = suggestionText(
		transaction.classification_suggestion?.subcategory
	);
	const categoryName = transaction.category?.name ?? suggestedCategory;
	const subcategoryName = transaction.subcategory?.name ?? suggestedSubcategory;
	const hasSavedClassification =
		!!transaction.category_id || !!transaction.subcategory_id;
	const hasSuggestion = !!suggestedCategory || !!suggestedSubcategory;

	return {
		...transaction,
		category_display_name: categoryName ?? null,
		subcategory_display_name: subcategoryName ?? null,
		classification_display_source: classificationDisplaySource(
			hasSavedClassification,
			hasSuggestion
		)
	};
}

function paginationFromUrl(url: URL) {
	const page = Math.max(
		0,
		Number.parseInt(url.searchParams.get('page') ?? '0', 10) || 0
	);
	return { page, from: page * PAGE_SIZE, to: page * PAGE_SIZE + PAGE_SIZE };
}

function selectedMonthFor(requestedMonth: string, monthOptions: string[]) {
	if (requestedMonth === ALL_MONTHS) return ALL_MONTHS;
	return requestedMonth || monthOptions[0] || '';
}

export async function loadTransactionList(
	supabase: SupabaseClient<Database>,
	householdId: string,
	userId: string,
	url: URL
) {
	const { page, from } = paginationFromUrl(url);
	const requestedMonth = url.searchParams.get('month') ?? '';
	const filters = readFilters(url);
	// Independent of which month is shown, so it runs while the transactions
	// are being read instead of after them.
	const lookups = Promise.all([
		supabaseAdmin
			.from('categories')
			.select(
				'id, name, parent_id, created_by_user_id, is_default, financial_treatment, created_at, household_id'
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
		loadUserCategoryExclusions(supabaseAdmin, householdId, userId)
	]);
	// Awaited below; this only keeps an early failure from being unhandled.
	lookups.catch(() => {});

	const monthRows = await selectAllStrict<{
		id: string;
		reference_month: string | null;
		date: string;
	}>('meses das transações', (from, to) =>
		filterByReadableAccess(
			supabaseAdmin
				.from('transactions')
				.select(`id, reference_month, date, ${READABLE_ACCESS_EMBED}`)
				.eq('household_id', householdId),
			userId
		)
			.order('id', { ascending: true })
			.range(from, to)
	);

	const monthOptions = Array.from(
		new Set(
			monthRows
				.map((row) => row.reference_month ?? monthFromDate(row.date))
				.filter(Boolean)
		)
	).sort((a, b) => b.localeCompare(a));
	const selectedMonth = selectedMonthFor(requestedMonth, monthOptions);

	const allTransactions = await selectAllStrict<LoadedTransaction>(
		'transações',
		(pageFrom, pageTo) => {
			let query = filterByReadableAccess(
				supabaseAdmin
					.from('transactions')
					.select(
						`
							*,
							${READABLE_ACCESS_EMBED},
							category:categories!transactions_category_id_fkey ( id, name, parent_id, financial_treatment ),
							subcategory:categories!transactions_subcategory_id_fkey ( id, name, parent_id, financial_treatment ),
							owner_profile:financial_profiles ( id, name, type )
						`
					)
					.eq('household_id', householdId),
				userId
			);
			query = applyTransactionQueryFilters(query, selectedMonth, filters)
				.order('date', { ascending: false })
				.order('created_at', { ascending: false })
				.order('id', { ascending: false })
				.range(pageFrom, pageTo);
			return query;
		}
	);

	const [
		{ data: categories },
		{ data: profiles },
		{ data: household },
		excludedCategoryIds
	] = await lookups;

	const categoryRows = (categories ?? []) as unknown as Array<{
		id: string;
		parent_id: string | null;
		financial_treatment: FinancialTreatment | null;
	}>;
	const categoryMap = new Map(
		categoryRows.map((category) => [category.id, category])
	);
	const enriched = (await attachPayerProfiles(allTransactions))
		.map(withClassificationDisplay)
		.map((transaction) => ({
			...transaction,
			financial_flow_kind: financialFlowKind(transaction, categoryMap)
		}));
	const filteredByFlow =
		filters.flow === ALL_FILTERS
			? enriched
			: enriched.filter((transaction) =>
					flowMatchesFilter(
						financialFlowKind(transaction, categoryMap),
						filters.flow as FlowFilter
					)
				);
	const selectedCategoryIds = new Set(
		enriched
			.flatMap((tx) => [tx.category_id, tx.subcategory_id])
			.filter((id): id is string => !!id)
	);
	const searchedRows = filters.q
		? filteredByFlow.filter((transaction) =>
				matchesSearch(transaction, filters.q)
			)
		: filteredByFlow;
	const sortedRows = sortByAmount(searchedRows, filters.sort);
	const hasMore = sortedRows.length > from + PAGE_SIZE;
	const assignmentProfiles = (profiles ?? [])
		.filter((p) => p.type === 'shared' || !!p.user_id)
		.map((p) =>
			p.type === 'shared' ? { ...p, name: household?.name ?? p.name } : p
		);
	const flowTotals = summarizeFinancialFlows(searchedRows, categoryMap);
	const summary = {
		count: flowTotals.count,
		expenses: flowTotals.expense - flowTotals.refund,
		credits: flowTotals.income,
		balance:
			flowTotals.income +
			flowTotals.refund +
			flowTotals.redemption +
			flowTotals.investmentIncome -
			flowTotals.expense -
			flowTotals.contribution,
		contributions: flowTotals.contribution,
		redemptions: flowTotals.redemption,
		investmentIncome: flowTotals.investmentIncome,
		transfers: flowTotals.transfer
	};

	return {
		transactions: sortedRows.slice(from, from + PAGE_SIZE),
		categories: filterCategoriesForUser(
			categories ?? [],
			userId,
			excludedCategoryIds,
			selectedCategoryIds
		),
		profiles: assignmentProfiles,
		accounts: await loadAccountNames(supabase, householdId),
		monthOptions,
		selectedMonth,
		filters,
		page,
		pageSize: PAGE_SIZE,
		hasMore,
		summary
	};
}
