// How much each holding earned in a given month, and how that compares to the
// CDI of the same month.
//
// A month's gain is not simply "value at the end minus value at the start":
// money put in during the month raises the end value without being return, and
// dividends taken out lower it without being loss. Both are removed first.
//
// Turning that gain into a percentage needs a denominator, and the honest one
// is Modified Dietz: contributions are weighted by how long they stayed
// invested, so R$ 10k that arrived on the 28th does not count as if it had
// worked the whole month. It is the standard the industry uses precisely
// because it needs nothing but the flows and their dates.

import {
	classifyEvent,
	deriveQuantity,
	restatementGap,
	type EventRow,
	type QuoteRow,
	type SnapshotRow
} from './investment-positions';
import { cdiFactor, type CdiRate } from './investment-returns';
import { computeCostBasis, type TaxAssetRow } from './investment-tax';

export interface MonthWindow {
	month: string; // YYYY-MM
	start: string; // last day of the previous month (the opening mark)
	end: string; // last day of this month, or today for the running month
}

export function monthWindow(month: string, today: string): MonthWindow {
	const [year, monthNumber] = month.split('-').map(Number);
	const start = new Date(Date.UTC(year, monthNumber - 1, 0))
		.toISOString()
		.slice(0, 10);
	const lastDay = new Date(Date.UTC(year, monthNumber, 0))
		.toISOString()
		.slice(0, 10);
	// The current month is measured up to today, not to a date that has not
	// happened yet.
	return { month, start, end: lastDay > today ? today : lastDay };
}

// A period is measured between two closing marks: the last close before it
// (start) and its own last day (end). Days and years follow the same rule as
// months, so one engine answers all three.
export interface PeriodWindow {
	start: string;
	end: string;
}

function addDays(iso: string, days: number): string {
	return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000)
		.toISOString()
		.slice(0, 10);
}

function isWeekend(iso: string): boolean {
	const weekday = new Date(`${iso}T00:00:00Z`).getUTCDay();
	return weekday === 0 || weekday === 6;
}

// A day opens at the previous trading day's close: Monday is measured from
// Friday, so the weekend never shows up as a flat day of its own.
export function dayWindow(day: string): PeriodWindow {
	let start = addDays(day, -1);
	while (isWeekend(start)) start = addDays(start, -1);
	return { start, end: day };
}

export function yearWindow(year: string, today: string): PeriodWindow {
	const lastDay = `${year}-12-31`;
	return {
		start: `${Number(year) - 1}-12-31`,
		end: lastDay > today ? today : lastDay
	};
}

// The most recent weekdays up to today (or the last Friday on a weekend).
export function recentDays(today: string, howMany = 10): string[] {
	const days: string[] = [];
	let day = today;
	while (days.length < howMany) {
		if (!isWeekend(day)) days.push(day);
		day = addDays(day, -1);
	}
	return days;
}

// How many years the returns page offers, and so how many year-end closes the
// quote history must hold for each of them to have an opening mark.
export const YEARS_SHOWN = 5;

// The closes that open each of the years shown: 31/12 of every year before the
// running one. The window before each date matches the tolerance a period
// gives its opening quote.
export function recentYearEnds(
	today: string,
	howMany = YEARS_SHOWN
): { from: string; to: string }[] {
	const year = Number(today.slice(0, 4));
	const ends: { from: string; to: string }[] = [];
	for (let back = 1; back <= howMany; back++)
		ends.push({
			from: `${year - back}-12-15`,
			to: `${year - back}-12-31`
		});
	return ends;
}

export function recentYears(today: string, firstYear: string): string[] {
	const years: string[] = [];
	for (let year = Number(today.slice(0, 4)); year >= Number(firstYear); year--)
		years.push(String(year));
	return years;
}

export function recentMonths(today: string, howMany = 2): string[] {
	const [year, monthNumber] = today.slice(0, 7).split('-').map(Number);
	const months: string[] = [];
	for (let back = 0; back < howMany; back++) {
		const date = new Date(Date.UTC(year, monthNumber - 1 - back, 1));
		months.push(date.toISOString().slice(0, 7));
	}
	return months;
}

function priceOnOrBefore(
	assetId: string,
	quotes: QuoteRow[],
	date: string
): number | null {
	let best: QuoteRow | null = null;
	for (const quote of quotes) {
		if (quote.asset_id !== assetId || quote.quote_date > date) continue;
		if (!best || quote.quote_date > best.quote_date) best = quote;
	}
	return best?.price ?? null;
}

// Bank-issued fixed income has no quote at all: B3 prints "-" where the
// closing price would be, so the position file carries a value without a
// price. Deriving the price back from that value is what keeps such holdings
// visible — without it they would weigh zero and quietly shrink both the
// measured patrimony and the amount reported as unmeasured.
function priceAt(
	assetId: string,
	quotes: QuoteRow[],
	snapshots: SnapshotRow[],
	date: string
): number | null {
	const quoted = priceOnOrBefore(assetId, quotes, date);
	if (quoted !== null) return quoted;
	let snapshot: SnapshotRow | null = null;
	for (const row of snapshots) {
		if (row.asset_id !== assetId || row.snapshot_date > date) continue;
		if (!snapshot || row.snapshot_date > snapshot.snapshot_date) snapshot = row;
	}
	if (!snapshot) return null;
	if (snapshot.close_price !== null) return snapshot.close_price;
	return snapshot.quantity !== 0
		? snapshot.net_value / snapshot.quantity
		: null;
}

// True when we hold a price at or after the opening mark. Without one, the
// asset's month cannot be measured at all — carrying an older price forward
// would silently book weeks of market movement into this month.
function hasPriceNear(
	assetId: string,
	quotes: QuoteRow[],
	date: string,
	toleranceDays = 12
): boolean {
	const floor = new Date(
		Date.parse(`${date}T00:00:00Z`) - toleranceDays * 86400000
	)
		.toISOString()
		.slice(0, 10);
	return quotes.some(
		(quote) =>
			quote.asset_id === assetId &&
			quote.quote_date <= date &&
			quote.quote_date >= floor
	);
}

interface DatedFlow {
	date: string;
	amount: number; // positive = money into the portfolio
}

// External flows of one asset inside the window, from the portfolio's side.
function flowsInWindow(
	assetId: string,
	events: EventRow[],
	window: PeriodWindow
): DatedFlow[] {
	const flows: DatedFlow[] = [];
	for (const event of events) {
		if (event.asset_id !== assetId || event.source === 'b3_negociacao')
			continue;
		if (event.event_date <= window.start || event.event_date > window.end)
			continue;
		const value = event.total_value ?? 0;
		if (value === 0) continue;
		const effect = classifyEvent(event);
		if (effect === 'quantity') {
			flows.push({
				date: event.event_date,
				amount: event.direction === 'credit' ? value : -value
			});
		} else if (effect === 'income' || effect === 'cost_basis') {
			// Cash leaving the portfolio: it is return already realized, so it is
			// added back to the gain rather than counted as a loss.
			flows.push({ date: event.event_date, amount: -value });
		}
	}
	return flows;
}

function daysBetween(from: string, to: string): number {
	return (
		(Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000
	);
}

// Modified Dietz: each contribution counts for the fraction of the period it
// was actually invested.
export function modifiedDietz(
	startValue: number,
	endValue: number,
	flows: DatedFlow[],
	window: PeriodWindow
): { gain: number; returnRate: number | null; averageCapital: number } {
	const netFlow = flows.reduce((sum, flow) => sum + flow.amount, 0);
	const gain = endValue - startValue - netFlow;
	const totalDays = daysBetween(window.start, window.end);
	if (totalDays <= 0)
		return { gain, returnRate: null, averageCapital: startValue };
	let weighted = startValue;
	for (const flow of flows) {
		const remaining = daysBetween(flow.date, window.end) / totalDays;
		weighted += flow.amount * Math.max(0, Math.min(1, remaining));
	}
	// A denominator at or below zero means the position was opened and closed
	// inside the window; the gain in reais is still meaningful, the rate is not.
	return {
		gain,
		returnRate: weighted > 0 ? gain / weighted : null,
		averageCapital: weighted
	};
}

export interface AssetMonthReturn {
	assetId: string;
	startQuantity: number;
	endQuantity: number;
	startValue: number;
	endValue: number;
	netFlow: number;
	gain: number;
	// Capital invested on average over the period, each flow weighted by the
	// days it stayed in: the denominator of the rate.
	averageCapital: number;
	returnRate: number | null;
	percentOfCdi: number | null;
	// Set when the asset has no usable opening price (bank-issued fixed income
	// has no public price at all). Value and flows are still reported.
	unpriced: boolean;
	// Set when a position file restated the holding by an amount the
	// movimentação stream does not explain (see restatementGap). The quantity
	// jumped with no flow behind it, so the month cannot be measured.
	divergent: boolean;
	// The unexplained quantity itself, so the UI can say how big the hole is.
	unexplainedQuantity: number | null;
}

export interface MonthReturn {
	month: string;
	start: string;
	end: string;
	cdiRate: number;
	startValue: number;
	endValue: number;
	netFlow: number;
	gain: number;
	returnRate: number | null;
	percentOfCdi: number | null;
	assets: AssetMonthReturn[];
	// What the measurement could not cover. The value is only what we could
	// still mark — a holding with no price anywhere in the period marks as
	// zero — so the count is what tells the reader something is missing.
	unpricedValue: number;
	unpricedCount: number;
	// Holdings left out because a position file restated them without a
	// matching movimentação — a missing import, not a missing price.
	divergentValue: number;
	divergentCount: number;
	// Last CDI day actually published inside the window. BCB publishes each
	// day's rate on the next business day, so a running period always ends a
	// day or two past it.
	cdiThrough: string | null;
	// First day whose CDI was estimated from the last published rate, when the
	// window reaches past the series (see estimateMissingCdi).
	cdiEstimatedFrom: string | null;
	// The series is behind by more than an estimate should cover: the
	// comparison is then measured against a short benchmark, and flattered.
	cdiStale: boolean;
}

interface AppliedPoint {
	month: string;
	applied: number; // capital put in and not yet taken out
	gross: number; // what it is worth
}

// The pair a broker shows as "Valor Aplicado" and "Saldo Bruto": the money
// that went in against what it became. Their gap is the accumulated gain, and
// watching it open (or close) says more than either line alone.
//
// Applied is not the sum of purchases: a sale removes the cost of what was
// sold, at the average price paid, which is exactly the cost basis the tax
// engine already tracks.
export interface AppliedSeries {
	points: AppliedPoint[];
	// Holdings left out because they cannot be valued across the whole window,
	// and what they are worth today — so the reader knows what the trend omits.
	excludedCount: number;
	excludedValue: number;
}

export function appliedSeries(
	assets: TaxAssetRow[],
	events: EventRow[],
	snapshots: SnapshotRow[],
	quotes: QuoteRow[],
	months: string[],
	today: string
): AppliedSeries {
	const ordered = [...months].sort((a, b) => a.localeCompare(b));
	const ends = ordered.map((month) => monthWindow(month, today).end);

	// A trend needs the same panel in every month. An asset priced only from
	// the day a position file arrived would enter the chart as a cliff — the
	// patrimony appearing to jump a third in a month — so it is left out of
	// the whole series rather than half of it.
	const eligible: TaxAssetRow[] = [];
	let excludedCount = 0;
	let excludedValue = 0;
	for (const asset of assets) {
		const pricedEverywhere = ends.every((end) => {
			const quantity = deriveQuantity(
				asset.id,
				snapshots,
				events,
				end
			).quantity;
			return (
				quantity === 0 || priceAt(asset.id, quotes, snapshots, end) !== null
			);
		});
		if (pricedEverywhere) {
			eligible.push(asset);
			continue;
		}
		excludedCount++;
		const last = ends.at(-1)!;
		const quantity = deriveQuantity(asset.id, snapshots, events, last).quantity;
		const price = priceAt(asset.id, quotes, snapshots, last);
		if (price !== null) excludedValue += quantity * price;
	}

	const points = ordered.map((month, index) => {
		const end = ends[index];
		let applied = 0;
		let gross = 0;
		for (const asset of eligible) {
			const quantity = deriveQuantity(
				asset.id,
				snapshots,
				events,
				end
			).quantity;
			const upTo = events.filter(
				(event) => event.asset_id === asset.id && event.event_date <= end
			);
			// An override with no date is capital already in place before the
			// window, so it counts from the first month shown.
			const seeded =
				asset.override_date === null || asset.override_date <= end
					? asset
					: { ...asset, override_quantity: null, override_total_cost: null };
			applied += Math.max(0, computeCostBasis(seeded, upTo).cost.totalCost);
			if (quantity === 0) continue;
			const price = priceAt(asset.id, quotes, snapshots, end);
			if (price !== null) gross += quantity * price;
		}
		return { month, applied, gross };
	});

	return { points, excludedCount, excludedValue };
}

// How many business days may be filled in. The daily CDI only moves on Copom
// decisions, so the last published rate is an excellent stand-in for the day
// or two BCB has not published yet; a longer gap means the sync is broken,
// and filling it would hide that.
const CDI_ESTIMATE_MAX_DAYS = 5;

// Extends the series through `through` with the last published rate, on
// weekdays only (holidays are slightly over-counted until BCB catches up).
export function estimateMissingCdi(
	rates: CdiRate[],
	through: string
): { rates: CdiRate[]; estimatedFrom: string | null } {
	let last: CdiRate | null = null;
	for (const rate of rates) if (!last || rate.date > last.date) last = rate;
	if (!last || last.date >= through) return { rates, estimatedFrom: null };
	const filled: CdiRate[] = [];
	let day = addDays(last.date, 1);
	while (day <= through && filled.length < CDI_ESTIMATE_MAX_DAYS) {
		if (!isWeekend(day)) filled.push({ date: day, rate: last.rate });
		day = addDays(day, 1);
	}
	return {
		rates: filled.length > 0 ? [...rates, ...filled] : rates,
		estimatedFrom: filled[0]?.date ?? null
	};
}

// True when a business day in (after, until] has no CDI even after the
// estimate: weekends never carry a rate, so they do not count as missing.
function hasWeekdayAfter(after: string, until: string): boolean {
	for (let day = addDays(after, 1); day <= until; day = addDays(day, 1))
		if (!isWeekend(day)) return true;
	return false;
}

function lastCdiDate(rates: CdiRate[], window: PeriodWindow): string | null {
	let last: string | null = null;
	for (const rate of rates) {
		if (rate.date <= window.start || rate.date > window.end) continue;
		if (!last || rate.date > last) last = rate.date;
	}
	return last;
}

function percentOfCdi(
	returnRate: number | null,
	cdiRate: number
): number | null {
	if (returnRate === null || cdiRate <= 0) return null;
	return (returnRate / cdiRate) * 100;
}

export function assetMonthReturn(
	assetId: string,
	window: PeriodWindow,
	snapshots: SnapshotRow[],
	events: EventRow[],
	quotes: QuoteRow[],
	cdiRate: number,
	// How old the opening quote may be. A month tolerates a stale fortnight;
	// a day does not, or a week of movement would land on a single day.
	toleranceDays = 12
): AssetMonthReturn {
	const startQuantity = deriveQuantity(
		assetId,
		snapshots,
		events,
		window.start
	).quantity;
	const endQuantity = deriveQuantity(
		assetId,
		snapshots,
		events,
		window.end
	).quantity;
	const startPrice = priceOnOrBefore(assetId, quotes, window.start);
	// The end only needs a mark to value the position; the start needs a real
	// quote, since a snapshot taken later would import weeks of movement.
	const endPrice = priceAt(assetId, quotes, snapshots, window.end);
	const flows = flowsInWindow(assetId, events, window);
	const netFlow = flows.reduce((sum, flow) => sum + flow.amount, 0);

	// A position opened during the month starts at zero by definition, so it
	// needs no opening price — only one at the end.
	const openedThisMonth = startQuantity === 0;
	const priced =
		endPrice !== null &&
		(openedThisMonth ||
			(startPrice !== null &&
				hasPriceNear(assetId, quotes, window.start, toleranceDays)));
	// A restatement the events do not explain moves the quantity with no flow
	// behind it, which Modified Dietz would read as pure gain.
	const gap = restatementGap(
		assetId,
		snapshots,
		events,
		window.start,
		window.end
	);
	const startValue = startPrice === null ? 0 : startQuantity * startPrice;
	const endValue = endPrice === null ? 0 : endQuantity * endPrice;

	if (!priced || gap !== null) {
		return {
			assetId,
			startQuantity,
			endQuantity,
			startValue,
			endValue,
			netFlow,
			gain: 0,
			averageCapital: 0,
			returnRate: null,
			percentOfCdi: null,
			unpriced: !priced,
			divergent: gap !== null,
			unexplainedQuantity: gap?.delta ?? null
		};
	}

	const { gain, returnRate, averageCapital } = modifiedDietz(
		startValue,
		endValue,
		flows,
		window
	);
	return {
		assetId,
		startQuantity,
		endQuantity,
		startValue,
		endValue,
		netFlow,
		gain,
		averageCapital,
		returnRate,
		percentOfCdi: percentOfCdi(returnRate, cdiRate),
		unpriced: false,
		divergent: false,
		unexplainedQuantity: null
	};
}

export type PeriodReturn = Omit<MonthReturn, 'month'> & { key: string };

export function periodReturn(
	assetIds: string[],
	key: string,
	window: PeriodWindow,
	snapshots: SnapshotRow[],
	events: EventRow[],
	quotes: QuoteRow[],
	rates: CdiRate[],
	toleranceDays = 12
): PeriodReturn {
	const estimate = estimateMissingCdi(rates, window.end);
	const cdiRate = cdiFactor(estimate.rates, window.start, window.end) - 1;
	const estimatedThrough = lastCdiDate(estimate.rates, window);
	const assets = assetIds.map((assetId) =>
		assetMonthReturn(
			assetId,
			window,
			snapshots,
			events,
			quotes,
			cdiRate,
			toleranceDays
		)
	);

	const priced = assets.filter((asset) => !asset.unpriced && !asset.divergent);
	// Only holdings actually present in the period count as gaps, and the test
	// is the position rather than the value: an LCA with no price at all still
	// has quotas, and is exactly the kind of gap worth declaring. An asset long
	// gone is not something the reader is missing.
	const held = (asset: AssetMonthReturn) =>
		asset.startQuantity > 0 || asset.endQuantity > 0;
	// The unpriced report is about what is still in the patrimony: a holding
	// that ended the period at zero is not something the total is missing.
	const unpriced = assets.filter(
		(asset) => asset.unpriced && asset.endQuantity > 0
	);
	// A holding with no price is already declared as such; the divergence is
	// only worth its own banner when the price was there and the position was
	// not.
	const divergent = assets.filter(
		(asset) => asset.divergent && !asset.unpriced && held(asset)
	);
	const startValue = priced.reduce((sum, a) => sum + a.startValue, 0);
	const endValue = priced.reduce((sum, a) => sum + a.endValue, 0);
	const netFlow = priced.reduce((sum, a) => sum + a.netFlow, 0);
	const gain = priced.reduce((sum, a) => sum + a.gain, 0);
	// The portfolio rate uses the summed values rather than averaging the
	// assets': a 30% gain on R$ 100 must not weigh like one on R$ 100k. The
	// capital is already weighted by the date of every flow.
	const denominator = priced.reduce((sum, a) => sum + a.averageCapital, 0);
	const returnRate = denominator > 0 ? gain / denominator : null;

	return {
		key,
		start: window.start,
		end: window.end,
		cdiRate,
		startValue,
		endValue,
		netFlow,
		gain,
		returnRate,
		percentOfCdi: percentOfCdi(returnRate, cdiRate),
		assets: assets.sort((a, b) => b.gain - a.gain),
		unpricedValue: unpriced.reduce((sum, asset) => sum + asset.endValue, 0),
		unpricedCount: unpriced.length,
		divergentValue: divergent.reduce((sum, asset) => sum + asset.endValue, 0),
		divergentCount: divergent.length,
		cdiThrough: lastCdiDate(rates, window),
		cdiEstimatedFrom:
			estimate.estimatedFrom && estimate.estimatedFrom > window.start
				? estimate.estimatedFrom
				: null,
		cdiStale: hasWeekdayAfter(estimatedThrough ?? window.start, window.end)
	};
}

export function monthReturn(
	assetIds: string[],
	month: string,
	today: string,
	snapshots: SnapshotRow[],
	events: EventRow[],
	quotes: QuoteRow[],
	rates: CdiRate[]
): MonthReturn {
	const { key, ...rest } = periodReturn(
		assetIds,
		month,
		monthWindow(month, today),
		snapshots,
		events,
		quotes,
		rates
	);
	return { month: key, ...rest };
}
