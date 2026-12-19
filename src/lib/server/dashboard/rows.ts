import type { FinancialTreatment } from '$lib/types/app';
import type { FlowKind } from '$lib/server/dashboard-flows';

export const NO_MONTH = 'Sem mes';

export type TransactionRow = {
	id: string;
	amount: number;
	currency: string | null;
	date: string;
	description: string;
	clean_description: string | null;
	reference_month: string | null;
	review_status: string;
	is_transfer: boolean;
	financial_treatment_override: FinancialTreatment | null;
	category_id: string | null;
	subcategory_id: string | null;
	owner_profile_id: string | null;
	paid_by_user_id: string | null;
	installment_number: number | null;
	installment_total: number | null;
	installment_group_key: string | null;
	category:
		| {
				id: string | null;
				name: string | null;
				parent_id: string | null;
				financial_treatment: FinancialTreatment | null;
		  }
		| Array<{
				id: string | null;
				name: string | null;
				parent_id: string | null;
				financial_treatment: FinancialTreatment | null;
		  }>
		| null;
	subcategory:
		| {
				id: string | null;
				name: string | null;
				parent_id: string | null;
				financial_treatment: FinancialTreatment | null;
		  }
		| Array<{
				id: string | null;
				name: string | null;
				parent_id: string | null;
				financial_treatment: FinancialTreatment | null;
		  }>
		| null;
	owner_profile: { id: string | null; name: string | null } | null;
	flow: FlowKind;
};

type CategoryRef = { id: string; name: string };
export type CategoryMap = Map<
	string,
	{
		id: string;
		name: string;
		parent_id: string | null;
		financial_treatment: FinancialTreatment | null;
	}
>;

export function buildCategoryMap(
	categories:
		| Array<{
				id: string;
				name: string | null;
				parent_id: string | null;
				financial_treatment?: FinancialTreatment | null;
		  }>
		| null
		| undefined
): CategoryMap {
	return new Map(
		(categories ?? []).map((category) => [
			category.id,
			{
				id: category.id,
				name: category.name ?? '',
				parent_id: category.parent_id ?? null,
				financial_treatment: category.financial_treatment ?? null
			}
		])
	);
}

function resolveCategory(
	rawCategory: TransactionRow['category'],
	categoryMap: CategoryMap
) {
	const category = Array.isArray(rawCategory)
		? (rawCategory[0] ?? null)
		: rawCategory;
	if (!category?.id) return { category: null, derivedSubcategory: null };
	if (!category.parent_id) {
		return {
			category: {
				id: category.id,
				name: category.name ?? 'Sem categoria'
			},
			derivedSubcategory: null
		};
	}
	const parent = categoryMap.get(category.parent_id);
	if (!parent) {
		return {
			category: {
				id: category.id,
				name: category.name ?? 'Sem categoria'
			},
			derivedSubcategory: null
		};
	}
	return {
		category: { id: parent.id, name: parent.name ?? 'Sem categoria' },
		derivedSubcategory: {
			id: category.id,
			name: category.name ?? 'Sem subcategoria'
		}
	};
}

export function resolveTaxonomy(
	tx: TransactionRow,
	categoryMap: CategoryMap
): { category: CategoryRef | null; subcategory: CategoryRef | null } {
	const rawSub = tx.subcategory;
	const { category, derivedSubcategory } = resolveCategory(
		tx.category,
		categoryMap
	);
	let subcategory: CategoryRef | null = derivedSubcategory;
	const sub = Array.isArray(rawSub) ? (rawSub[0] ?? null) : rawSub;
	if (sub && sub.id && sub.id !== category?.id) {
		subcategory = { id: sub.id, name: sub.name ?? 'Sem subcategoria' };
	}

	return { category, subcategory };
}

function monthFromDate(date: string | null | undefined) {
	return date?.slice(0, 7) || NO_MONTH;
}

export function rowMonth(
	row: Pick<TransactionRow, 'reference_month' | 'date'>
) {
	return row.reference_month || monthFromDate(row.date);
}

// Single funnel for everything the dashboard reports: every total, chart and
// trend downstream is built from this list, so excluding transfers and
// investment flows here covers them all rather than repeating the check per
// aggregation.
export function countsTowardTotals(transaction: TransactionRow) {
	return (
		transaction.flow === 'income' ||
		transaction.flow === 'expense' ||
		transaction.flow === 'refund'
	);
}

export function selectDashboardRows(transactions: TransactionRow[], url: URL) {
	const visibleAllMonths = transactions.filter(countsTowardTotals);
	const monthOptions = Array.from(
		new Set(
			transactions
				.filter((row) => row.flow !== 'excluded')
				.map(rowMonth)
				.filter((month) => month !== NO_MONTH)
		)
	).sort((left, right) => right.localeCompare(left));
	const selectedMonth = url.searchParams.get('month') || monthOptions[0] || '';
	const selectedIndex = monthOptions.indexOf(selectedMonth);
	const previousMonth =
		selectedIndex >= 0 ? monthOptions[selectedIndex + 1] || '' : '';
	const monthRows = selectedMonth
		? visibleAllMonths.filter(
				(transaction) => rowMonth(transaction) === selectedMonth
			)
		: visibleAllMonths;
	const allMonthRows = selectedMonth
		? transactions.filter(
				(transaction) =>
					rowMonth(transaction) === selectedMonth &&
					transaction.flow !== 'excluded'
			)
		: transactions.filter((transaction) => transaction.flow !== 'excluded');
	const profileId = url.searchParams.get('profile') ?? '';
	const categoryId = url.searchParams.get('category') ?? '';
	const reviewStatus = url.searchParams.get('review_status') ?? '';
	const matchesFilters = (transaction: TransactionRow) =>
		(!profileId || transaction.owner_profile_id === profileId) &&
		(!categoryId || transaction.category_id === categoryId) &&
		(!reviewStatus || transaction.review_status === reviewStatus);
	const filtered = monthRows.filter(matchesFilters);
	const filteredAll = allMonthRows.filter(matchesFilters);
	const filteredVisibleAllMonths = visibleAllMonths.filter(matchesFilters);
	const previousRows = previousMonth
		? filteredVisibleAllMonths.filter(
				(transaction) => rowMonth(transaction) === previousMonth
			)
		: [];
	return {
		visibleAllMonths,
		filteredVisibleAllMonths,
		monthOptions,
		selectedMonth,
		previousMonth,
		monthRows,
		previousRows,
		filtered,
		filteredAll,
		filters: { profileId, categoryId, reviewStatus }
	};
}
