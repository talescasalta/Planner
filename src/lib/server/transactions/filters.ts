import { cleanSearchTerm } from '$lib/transaction-search';
import {
	SPENDING_FLOW_FILTER,
	isFlowFilter,
	type FlowFilter
} from '$lib/server/financial-treatment';

export const ALL_MONTHS = 'all';
export const ALL_FILTERS = 'all';
const UNKNOWN_SOURCE = 'unknown';
// Account names are free text, so "rows without an account" needs a value no
// name can plausibly take.
const NO_ACCOUNT_FILTER = '__none__';
const VALID_SOURCE_TYPES = new Set([
	'credit_card',
	'bank_account',
	'vale_alimentacao',
	'vale_refeicao',
	UNKNOWN_SOURCE
]);
const VALID_REVIEW_STATUSES = new Set(['needs_review', 'confirmed', 'ignored']);
// Lets the dashboard's Receitas and Despesas cards link straight to the rows
// behind the figure, which is otherwise only reachable by scanning the list.
const VALID_DIRECTIONS = new Set(['in', 'out']);
// Sorting by amount has to happen before the list is cut into pages; sorting
// only the loaded page hid large rows that sat on a later page by date.
const AMOUNT_SORTS = new Set(['amount_desc', 'amount_asc']);
const VALID_FLOWS = new Set<FlowFilter>([
	SPENDING_FLOW_FILTER,
	'expense',
	'refund',
	'income',
	'contribution',
	'redemption',
	'investment_income',
	'transfer'
]);

function cleanFilter(value: string | null | undefined): string {
	return String(value ?? '').trim();
}

export function readFilters(url: URL) {
	const sourceType = cleanFilter(url.searchParams.get('source_type'));
	const profileId = cleanFilter(url.searchParams.get('profile_id'));
	const status = cleanFilter(url.searchParams.get('status'));
	const direction = cleanFilter(url.searchParams.get('direction'));
	const flow = cleanFilter(url.searchParams.get('flow'));
	const sort = cleanFilter(url.searchParams.get('sort'));
	return {
		sourceType: VALID_SOURCE_TYPES.has(sourceType) ? sourceType : ALL_FILTERS,
		account: cleanFilter(url.searchParams.get('account')) || ALL_FILTERS,
		profileId,
		categoryId: cleanFilter(url.searchParams.get('category_id')),
		subcategoryId: cleanFilter(url.searchParams.get('subcategory_id')),
		status: VALID_REVIEW_STATUSES.has(status) ? status : ALL_FILTERS,
		direction: VALID_DIRECTIONS.has(direction) ? direction : ALL_FILTERS,
		flow: isFlowFilter(flow) && VALID_FLOWS.has(flow) ? flow : ALL_FILTERS,
		sort: AMOUNT_SORTS.has(sort) ? sort : '',
		// Free-text search runs here, over the whole filtered month, so a match
		// on a later page by date is still found.
		q: cleanSearchTerm(url.searchParams.get('q'))
	};
}

// Array.prototype.sort is stable, so rows with the same amount keep the
// date order the query returned them in.
export function sortByAmount<T extends { amount: number | string }>(
	rows: T[],
	sort: string
): T[] {
	if (!AMOUNT_SORTS.has(sort)) return rows;
	const sign = sort === 'amount_asc' ? 1 : -1;
	return [...rows].sort((a, b) => sign * (Number(a.amount) - Number(b.amount)));
}

// Carries the active filters across a redirect so an edit does not drop the
// user back into an unfiltered list. `all` is the absent value for the filters
// that have one; the category fields simply drop when empty.
const FORWARDED_FILTERS: Array<{
	field: string;
	param: string;
	absent: string;
}> = [
	{ field: 'source_type_filter', param: 'source_type', absent: ALL_FILTERS },
	{ field: 'account_filter', param: 'account', absent: ALL_FILTERS },
	{ field: 'profile_id_filter', param: 'profile_id', absent: '' },
	{ field: 'category_id_filter', param: 'category_id', absent: '' },
	{
		field: 'subcategory_id_filter',
		param: 'subcategory_id',
		absent: ''
	},
	{ field: 'status_filter', param: 'status', absent: ALL_FILTERS },
	{ field: 'direction_filter', param: 'direction', absent: ALL_FILTERS },
	{ field: 'flow_filter', param: 'flow', absent: ALL_FILTERS },
	{ field: 'sort_filter', param: 'sort', absent: '' },
	{ field: 'q_filter', param: 'q', absent: '' }
];

export function appendFilters(params: URLSearchParams, formData: FormData) {
	for (const { field, param, absent } of FORWARDED_FILTERS) {
		const value = cleanFilter(formData.get(field)?.toString());
		if (value && value !== absent) params.set(param, value);
	}
}

// Where a row came from: the kind of source and the named account.
function applyOriginFilters(
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	query: any,
	filters: ReturnType<typeof readFilters>
) {
	if (filters.sourceType === UNKNOWN_SOURCE)
		query = query.is('source_type', null);
	else if (filters.sourceType !== ALL_FILTERS)
		query = query.eq('source_type', filters.sourceType);
	if (filters.account === NO_ACCOUNT_FILTER)
		query = query.is('source_name', null);
	else if (filters.account !== ALL_FILTERS)
		query = query.eq('source_name', filters.account);
	return query;
}

// Supabase's inferred filter-builder type changes with each select shape; keep
// this small adapter local until the generated Database type is available.
export function applyTransactionQueryFilters(
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	query: any,
	selectedMonth: string,
	filters: ReturnType<typeof readFilters>
) {
	if (selectedMonth && selectedMonth !== ALL_MONTHS)
		query = query.eq('reference_month', selectedMonth);
	query = applyOriginFilters(query, filters);
	if (filters.profileId)
		query = query.eq('owner_profile_id', filters.profileId);
	if (filters.categoryId) query = query.eq('category_id', filters.categoryId);
	if (filters.subcategoryId)
		query = query.eq('subcategory_id', filters.subcategoryId);
	if (filters.status !== ALL_FILTERS)
		query = query.eq('review_status', filters.status);
	// Zero-amount rows are dropped at import, so "in" and "out" together still
	// cover everything the unfiltered view shows.
	if (filters.direction === 'in') query = query.gt('amount', 0);
	else if (filters.direction === 'out') query = query.lt('amount', 0);
	return query;
}
