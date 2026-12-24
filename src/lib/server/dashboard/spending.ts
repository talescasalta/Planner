import { summarizeFinancialFlows } from '$lib/server/dashboard-flows';
import {
	NO_MONTH,
	countsTowardTotals,
	resolveTaxonomy,
	rowMonth,
	type CategoryMap,
	type TransactionRow
} from './rows';

const UNCATEGORIZED_ID = '__uncategorized__';
const UNCATEGORIZED_SUB_ID = '__unspecified__';

type FlowRow = Pick<TransactionRow, 'amount' | 'flow'>;

// Refunds come back negative so every aggregate nets them against the spending
// they reimburse instead of counting them as income.
export function expenseValue(row: FlowRow) {
	const amount = Number(row.amount);
	if (row.flow === 'expense') return Math.abs(amount);
	if (row.flow === 'refund') return -amount;
	return 0;
}

// Only earned income: refunds, dividends and transfers are not what the
// household lives on.
function creditValue(row: FlowRow) {
	return row.flow === 'income' ? Number(row.amount) : 0;
}

export function summarize(
	rows: TransactionRow[],
	categoryMap: CategoryMap = new Map()
) {
	const operatingRows = rows.filter(countsTowardTotals);
	const totals = summarizeFinancialFlows(operatingRows, categoryMap);
	const needsReview = operatingRows.filter(
		(row) => row.review_status === 'needs_review'
	).length;
	const uncategorized = operatingRows.filter(
		(row) => !row.category_id && row.flow === 'expense'
	).length;
	const expenses = totals.expense - totals.refund;
	return {
		count: totals.count,
		expenses,
		refunds: totals.refund,
		credits: totals.income,
		balance: totals.income - expenses,
		needsReview,
		uncategorized
	};
}

type HierarchyChild = { id: string; name: string; total: number };
type HierarchyNode = {
	id: string;
	name: string;
	total: number;
	children: HierarchyChild[];
};

function hierarchyNode(
	map: Map<string, HierarchyNode>,
	id: string,
	name: string
) {
	const existing = map.get(id);
	if (existing) return existing;
	const created: HierarchyNode = { id, name, total: 0, children: [] };
	map.set(id, created);
	return created;
}

function hierarchyChild(node: HierarchyNode, id: string, name: string) {
	const existing = node.children.find((child) => child.id === id);
	if (existing) return existing;
	const created = { id, name, total: 0 };
	node.children.push(created);
	return created;
}

export function buildHierarchy(
	rows: TransactionRow[],
	categoryMap: CategoryMap
) {
	const map = new Map<string, HierarchyNode>();
	for (const tx of rows) {
		const expense = expenseValue(tx);
		if (expense === 0) continue;
		const { category, subcategory } = resolveTaxonomy(tx, categoryMap);
		const catId = category?.id ?? UNCATEGORIZED_ID;
		const catName = category?.name ?? 'Sem categoria';
		const node = hierarchyNode(map, catId, catName);
		node.total += expense;
		const subId = subcategory?.id ?? UNCATEGORIZED_SUB_ID;
		const subName = subcategory?.name ?? 'Sem subcategoria';
		const child = hierarchyChild(node, subId, subName);
		child.total += expense;
	}
	// A refund landing in a month without the matching expense can leave a
	// category net-negative; it has no share of spending to draw.
	return Array.from(map.values())
		.filter((n) => n.total > 0)
		.map((n) => ({
			...n,
			children: n.children
				.filter((child) => child.total > 0)
				.sort((a, b) => b.total - a.total)
		}))
		.sort((a, b) => b.total - a.total);
}

export function aggregateBy(
	rows: TransactionRow[],
	keyFor: (row: TransactionRow) => { id: string; name: string }
) {
	const map = new Map<string, { id: string; name: string; total: number }>();
	for (const row of rows) {
		const expense = expenseValue(row);
		if (expense === 0) continue;
		const { id, name } = keyFor(row);
		const existing = map.get(id);
		if (existing) existing.total += expense;
		else map.set(id, { id, name, total: expense });
	}
	const total = Array.from(map.values()).reduce((s, n) => s + n.total, 0);
	return Array.from(map.values())
		.sort((a, b) => b.total - a.total)
		.map((n) => ({
			...n,
			share: total > 0 ? Math.round((n.total / total) * 100) : 0
		}));
}

export function buildMonthlyTrend(rows: TransactionRow[]) {
	const map = new Map<string, { expenses: number; credits: number }>();
	for (const row of rows) {
		const month = rowMonth(row);
		if (month === NO_MONTH) continue;
		const bucket = map.get(month) ?? { expenses: 0, credits: 0 };
		bucket.expenses += expenseValue(row);
		bucket.credits += creditValue(row);
		map.set(month, bucket);
	}
	return Array.from(map, ([month, value]) => ({
		month,
		...value,
		balance: value.credits - value.expenses
	}))
		.sort((a, b) => a.month.localeCompare(b.month))
		.slice(-6);
}

// Per-month expense totals keyed by top-level category, over every month that
// has data. Feeds the category trend chart and the above-normal comparison.
export function buildCategoryMonthTotals(
	rows: TransactionRow[],
	categoryMap: CategoryMap
) {
	const byMonth = new Map<
		string,
		Map<string, { id: string; name: string; total: number }>
	>();
	for (const tx of rows) {
		const expense = expenseValue(tx);
		if (expense === 0) continue;
		const month = rowMonth(tx);
		if (month === NO_MONTH) continue;
		const { category } = resolveTaxonomy(tx, categoryMap);
		const id = category?.id ?? UNCATEGORIZED_ID;
		const name = category?.name ?? 'Sem categoria';
		const bucket = byMonth.get(month) ?? new Map();
		const entry = bucket.get(id) ?? { id, name, total: 0 };
		entry.total += expense;
		bucket.set(id, entry);
		byMonth.set(month, bucket);
	}
	return byMonth;
}

const TREND_WINDOW = 12;
const TREND_TOP_CATEGORIES = 5;
const OTHERS_ID = '__others__';

export function buildCategoryTrend(
	byMonth: ReturnType<typeof buildCategoryMonthTotals>
) {
	const months = Array.from(byMonth.keys()).sort().slice(-TREND_WINDOW);
	if (months.length === 0)
		return {
			months: [],
			series: [] as { id: string; name: string }[],
			points: []
		};

	const totals = new Map<string, { id: string; name: string; total: number }>();
	for (const month of months) {
		for (const entry of byMonth.get(month)?.values() ?? []) {
			const acc = totals.get(entry.id) ?? {
				id: entry.id,
				name: entry.name,
				total: 0
			};
			acc.total += entry.total;
			totals.set(entry.id, acc);
		}
	}
	const ranked = Array.from(totals.values()).sort((a, b) => b.total - a.total);
	const top = ranked.slice(0, TREND_TOP_CATEGORIES);
	const hasOthers = ranked.length > TREND_TOP_CATEGORIES;
	const series = [
		...top.map((c) => ({ id: c.id, name: c.name })),
		...(hasOthers ? [{ id: OTHERS_ID, name: 'Outras' }] : [])
	];
	const topIds = new Set(top.map((c) => c.id));

	const points = months.map((month) => {
		const bucket = byMonth.get(month);
		const values: Record<string, number> = {};
		let total = 0;
		for (const s of series) values[s.id] = 0;
		for (const entry of bucket?.values() ?? []) {
			const key = topIds.has(entry.id) ? entry.id : OTHERS_ID;
			if (key === OTHERS_ID && !hasOthers) continue;
			values[key] = (values[key] ?? 0) + entry.total;
			total += entry.total;
		}
		return { month, total, values };
	});

	return { months, series, points };
}

const ABOVE_NORMAL_BASELINE_MONTHS = 6;
const ABOVE_NORMAL_MIN_DELTA = 30;

function categoryTotalsForMonths(
	byMonth: ReturnType<typeof buildCategoryMonthTotals>,
	months: string[]
) {
	const totals = new Map<string, number>();
	const names = new Map<string, string>();
	for (const month of months) {
		for (const entry of byMonth.get(month)?.values() ?? []) {
			totals.set(entry.id, (totals.get(entry.id) ?? 0) + entry.total);
			names.set(entry.id, entry.name);
		}
	}
	return { totals, names };
}

// Average of the months before the selected one, per category. Null until there
// are two of them: a single month says nothing about what is usual.
function categoryBaseline(
	byMonth: ReturnType<typeof buildCategoryMonthTotals>,
	selectedMonth: string
) {
	if (!selectedMonth) return null;
	const previousMonths = Array.from(byMonth.keys())
		.filter((m) => m < selectedMonth)
		.sort()
		.slice(-ABOVE_NORMAL_BASELINE_MONTHS);
	if (previousMonths.length < 2) return null;
	const { totals, names } = categoryTotalsForMonths(byMonth, previousMonths);
	const averages = new Map(
		Array.from(totals, ([id, total]) => [id, total / previousMonths.length])
	);
	return { averages, names };
}

export function buildCategoryBaselines(
	byMonth: ReturnType<typeof buildCategoryMonthTotals>,
	selectedMonth: string
): Record<string, number> {
	return Object.fromEntries(
		categoryBaseline(byMonth, selectedMonth)?.averages ?? []
	);
}

export function buildAboveNormal(
	byMonth: ReturnType<typeof buildCategoryMonthTotals>,
	selectedMonth: string
) {
	const baseline = categoryBaseline(byMonth, selectedMonth);
	if (!baseline) return [];

	const current = categoryTotalsForMonths(byMonth, [selectedMonth]);
	const names = new Map([...baseline.names, ...current.names]);

	const out: Array<{
		id: string;
		name: string;
		current: number;
		baseline: number;
		delta: number;
		deltaPercent: number | null;
	}> = [];
	for (const id of new Set([
		...current.totals.keys(),
		...baseline.averages.keys()
	])) {
		const currentTotal = current.totals.get(id) ?? 0;
		const baselineTotal = baseline.averages.get(id) ?? 0;
		const delta = currentTotal - baselineTotal;
		if (Math.abs(delta) < ABOVE_NORMAL_MIN_DELTA) continue;
		out.push({
			id,
			name: names.get(id) ?? 'Sem categoria',
			current: currentTotal,
			baseline: baselineTotal,
			delta,
			deltaPercent:
				baselineTotal > 0 ? Math.round((delta / baselineTotal) * 100) : null
		});
	}
	return out.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 8);
}

export function buildSavingsHistory(rows: TransactionRow[]) {
	const map = new Map<string, { expenses: number; credits: number }>();
	for (const row of rows) {
		const month = rowMonth(row);
		if (month === NO_MONTH) continue;
		const bucket = map.get(month) ?? { expenses: 0, credits: 0 };
		bucket.expenses += expenseValue(row);
		bucket.credits += creditValue(row);
		map.set(month, bucket);
	}
	return Array.from(map, ([month, v]) => ({
		month,
		expenses: v.expenses,
		credits: v.credits,
		rate: v.credits > 0 ? (v.credits - v.expenses) / v.credits : null
	}))
		.sort((a, b) => a.month.localeCompare(b.month))
		.slice(-12);
}
