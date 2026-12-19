import { NO_MONTH, rowMonth, type TransactionRow } from './rows';
import { expenseValue, type buildSavingsHistory } from './spending';

function addMonths(month: string, delta: number): string {
	const [y, m] = month.split('-').map(Number);
	if (!y || !m) return month;
	const total = y * 12 + (m - 1) + delta;
	const year = Math.floor(total / 12);
	const mon = (total % 12) + 1;
	return `${year}-${String(mon).padStart(2, '0')}`;
}

function recurrenceKey(tx: TransactionRow): string {
	return (tx.clean_description || tx.description || '')
		.normalize('NFD')
		.replace(/\p{Diacritic}/gu, '')
		.replace(/\s+/g, ' ')
		.trim()
		.toUpperCase();
}

const RECURRENCE_LOOKBACK_MONTHS = 3;
const RECURRENCE_MIN_HITS = 2;

function recurringMonthsByKey(rows: TransactionRow[], lookback: Set<string>) {
	const keyMonths = new Map<string, Set<string>>();
	for (const transaction of rows) {
		if (transaction.flow !== 'expense') continue;
		const month = rowMonth(transaction);
		if (!lookback.has(month)) continue;
		const key = recurrenceKey(transaction);
		if (!key) continue;
		const months = keyMonths.get(key) ?? new Set<string>();
		months.add(month);
		keyMonths.set(key, months);
	}
	return keyMonths;
}

// A selected-month expense counts as "fixed" when it is an installment or when
// the same establishment shows up in at least 2 of the 3 previous months.
export function buildFixedVsVariable(
	rows: TransactionRow[],
	selectedMonth: string
) {
	if (!selectedMonth)
		return {
			fixedTotal: 0,
			variableTotal: 0,
			topFixed: [] as Array<{ name: string; total: number }>
		};
	const lookback = new Set(
		Array.from({ length: RECURRENCE_LOOKBACK_MONTHS }, (_, i) =>
			addMonths(selectedMonth, -(i + 1))
		)
	);
	const keyMonths = recurringMonthsByKey(rows, lookback);

	let fixedTotal = 0;
	let variableTotal = 0;
	const fixedByKey = new Map<string, { name: string; total: number }>();
	for (const tx of rows) {
		if (tx.flow !== 'expense' || rowMonth(tx) !== selectedMonth) continue;
		const expense = Math.abs(Number(tx.amount));
		const key = recurrenceKey(tx);
		const recurring = (keyMonths.get(key)?.size ?? 0) >= RECURRENCE_MIN_HITS;
		const isInstallment = (tx.installment_total ?? 0) >= 2;
		if (recurring || isInstallment) {
			fixedTotal += expense;
			const entry = fixedByKey.get(key) ?? {
				name: tx.clean_description || tx.description,
				total: 0
			};
			entry.total += expense;
			fixedByKey.set(key, entry);
		} else {
			variableTotal += expense;
		}
	}
	const topFixed = Array.from(fixedByKey.values())
		.sort((a, b) => b.total - a.total)
		.slice(0, 5);
	return { fixedTotal, variableTotal, topFixed };
}

const FORECAST_MONTHS = 6;

function latestInstallments(rows: TransactionRow[]) {
	const latestByGroup = new Map<string, TransactionRow>();
	for (const transaction of rows) {
		if (
			!transaction.installment_group_key ||
			!transaction.installment_number ||
			!transaction.installment_total
		)
			continue;
		if (transaction.flow !== 'expense') continue;
		const current = latestByGroup.get(transaction.installment_group_key);
		if (
			!current ||
			transaction.installment_number > (current.installment_number ?? 0)
		) {
			latestByGroup.set(transaction.installment_group_key, transaction);
		}
	}
	return latestByGroup.values();
}

function addInstallmentProjection(
	totals: Map<string, { total: number; count: number }>,
	transaction: TransactionRow,
	baseMonth: string
) {
	const remaining =
		(transaction.installment_total ?? 0) -
		(transaction.installment_number ?? 0);
	const startMonth = rowMonth(transaction);
	if (remaining <= 0 || startMonth === NO_MONTH) return 0;
	const amount = Math.abs(Number(transaction.amount));
	let committed = 0;
	for (let index = 1; index <= remaining; index += 1) {
		const month = addMonths(startMonth, index);
		if (baseMonth && month <= baseMonth) continue;
		committed += amount;
		const bucket = totals.get(month) ?? { total: 0, count: 0 };
		bucket.total += amount;
		bucket.count += 1;
		totals.set(month, bucket);
	}
	return committed;
}

// Projects the amounts already committed in installments. For each installment
// group, the latest known row tells how many installments remain; each one
// lands in a subsequent month with (approximately) the same amount.
export function buildInstallmentForecast(
	rows: TransactionRow[],
	baseMonth: string
) {
	const totals = new Map<string, { total: number; count: number }>();
	let totalCommitted = 0;
	for (const transaction of latestInstallments(rows)) {
		totalCommitted += addInstallmentProjection(totals, transaction, baseMonth);
	}
	const months = Array.from(totals, ([month, v]) => ({ month, ...v }))
		.sort((a, b) => a.month.localeCompare(b.month))
		.slice(0, FORECAST_MONTHS);
	return { months, totalCommitted };
}

// Straight-line projection for the running calendar month: how the month is
// likely to close if spending keeps the current daily pace. Only rows DATED
// inside the current calendar month count as "spent so far" — an imported
// statement lands as a lump in the reference month with purchase dates mostly
// from the previous month, and extrapolating that lump would wildly overshoot.
export function buildProjection(
	monthRows: TransactionRow[],
	selectedMonth: string,
	savingsHistory: ReturnType<typeof buildSavingsHistory>,
	now: Date
) {
	const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
	if (!selectedMonth || selectedMonth !== currentMonth) return null;
	const dayOfMonth = now.getDate();
	const daysInMonth = new Date(
		now.getFullYear(),
		now.getMonth() + 1,
		0
	).getDate();
	if (dayOfMonth < 3) return null;
	const spent = monthRows
		.filter((row) => row.date?.startsWith(currentMonth))
		.reduce((sum, row) => sum + expenseValue(row), 0);
	if (spent === 0) return null;
	const projected = (spent / dayOfMonth) * daysInMonth;
	const previous = savingsHistory
		.filter((h) => h.month < selectedMonth)
		.slice(-3);
	const baseline =
		previous.length > 0
			? previous.reduce((s, h) => s + h.expenses, 0) / previous.length
			: null;
	return {
		spent,
		projected,
		baseline,
		percentVsBaseline:
			baseline && baseline > 0
				? Math.round(((projected - baseline) / baseline) * 100)
				: null
	};
}

const NEW_MERCHANT_MIN_TOTAL = 40;

export function findNewMerchants(
	visible: TransactionRow[],
	monthRows: TransactionRow[],
	month: string
) {
	const lookback = new Set(
		Array.from({ length: 3 }, (_, index) => addMonths(month, -(index + 1)))
	);
	const previousKeys = new Set(
		visible
			.filter(
				(transaction) =>
					lookback.has(rowMonth(transaction)) && transaction.flow === 'expense'
			)
			.map(recurrenceKey)
	);
	const totals = new Map<string, number>();
	for (const transaction of monthRows) {
		if (transaction.flow !== 'expense') continue;
		const key = recurrenceKey(transaction);
		if (!key || previousKeys.has(key)) continue;
		totals.set(
			key,
			(totals.get(key) ?? 0) + Math.abs(Number(transaction.amount))
		);
	}
	return Array.from(totals, ([name, total]) => ({ name, total }))
		.filter((merchant) => merchant.total >= NEW_MERCHANT_MIN_TOTAL)
		.sort((left, right) => right.total - left.total)
		.slice(0, 5);
}
