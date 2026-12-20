import { isForeignCurrency, loadFxRates } from '$lib/server/fx-rates';
import { firstMonth, wealthHistory } from '$lib/server/investment-wealth';
import type { WealthMonth } from '$lib/investments/wealth';
import type { PageServerLoad } from './$types';
import { brazilToday } from '$lib/server/brazil-date';
import { getUserHouseholdId } from '$lib/server/household';
import { loadCdiRates } from '$lib/server/investment-cdi';
import {
	appliedSeries,
	dayWindow,
	monthWindow,
	periodReturn,
	recentDays,
	recentMonths,
	recentYears,
	yearWindow,
	YEARS_SHOWN,
	type AppliedSeries,
	type PeriodReturn,
	type PeriodWindow
} from '$lib/server/investment-monthly';
import {
	buildCashFlows,
	compareToCdi,
	twrSeries,
	valuationSeries,
	xirr
} from '$lib/server/investment-returns';
import { monthlyPassiveIncome } from '$lib/server/investment-positions';
import {
	loadInvestmentRows,
	valuePositions,
	type InvestmentRows
} from '$lib/server/investment-overview';
import type { TaxAssetRow } from '$lib/server/investment-tax';

const HOW_MANY_DAYS = 10;
const HOW_MANY_MONTHS = 6;
// A day is measured from the previous close, so its opening quote may be a
// long weekend old at most; anything staler would book days of movement on
// one day.
const DAY_TOLERANCE_DAYS = 5;

interface AssetLabel {
	label: string;
	owner: string;
	assetClass: string;
}

// Performance has two halves that answer different questions: a single
// money-weighted rate covering the whole history (the only thing computable
// from B3's one snapshot), and a time-weighted curve that starts the day the
// quotes cron began recording prices.
async function buildPerformance(
	rows: InvestmentRows,
	positions: { assetId: string; value: number }[],
	today: string
) {
	const { assets, events, quotes, snapshots } = rows;
	const valueByAsset = new Map(positions.map((p) => [p.assetId, p.value]));
	const { flows, excludedAssetIds } = buildCashFlows(
		assets,
		events,
		valueByAsset,
		today
	);
	const first = flows.reduce<string | null>(
		(earliest, flow) =>
			!earliest || flow.date < earliest ? flow.date : earliest,
		null
	);
	const rate = xirr(flows);
	const rates = first ? await loadCdiRates(first, today) : [];
	const sinceInception =
		rate !== null && first ? compareToCdi(rate, rates, first, today) : null;

	// Only dates the cron actually priced can anchor a valuation.
	const quoteDates = [
		...new Set(
			quotes.filter((q) => q.source !== 'snapshot').map((q) => q.quote_date)
		)
	];
	const curve =
		quoteDates.length >= 2
			? twrSeries(
					valuationSeries(
						assets.map((asset) => asset.id),
						snapshots,
						events,
						quotes,
						quoteDates
					),
					rates
				)
			: [];

	const excludedLabels = assets
		.filter((asset) => excludedAssetIds.includes(asset.id))
		.map((asset) => asset.ticker ?? asset.name);
	const totalValue = positions.reduce((sum, p) => sum + p.value, 0);
	const coveredValue = positions
		.filter((p) => !excludedAssetIds.includes(p.assetId))
		.reduce((sum, p) => sum + p.value, 0);

	return {
		sinceInception,
		curve,
		excludedLabels,
		coveragePercent: totalValue > 0 ? (coveredValue / totalValue) * 100 : 0
	};
}

export const load: PageServerLoad = async ({
	locals: { supabase, safeGetSession }
}) => {
	const empty = {
		wealth: [] as WealthMonth[],
		personalWealth: [] as WealthMonth[],
		performance: {
			sinceInception: null,
			curve: [] as { date: string; portfolioIndex: number; cdiIndex: number }[],
			excludedLabels: [] as string[],
			coveragePercent: 0
		},
		income: [] as { month: string; recurring: number; maturity: number }[],
		applied: {
			points: [],
			excludedCount: 0,
			excludedValue: 0
		} as AppliedSeries,
		days: [] as PeriodReturn[],
		months: [] as PeriodReturn[],
		years: [] as PeriodReturn[],
		labels: {} as Record<string, AssetLabel>,
		currentUserId: '',
		owners: [] as string[]
	};
	const { user } = await safeGetSession();
	if (!user) return empty;
	const householdId = await getUserHouseholdId(supabase, user.id);
	if (!householdId) return empty;

	const rows = await loadInvestmentRows(supabase, householdId);
	const { assets, snapshots, events, quotes } = rows;
	if (assets.length === 0) return { ...empty, currentUserId: user.id };

	const today = brazilToday();
	const firstYear = events.reduce(
		(earliest, event) =>
			event.event_date.slice(0, 4) < earliest
				? event.event_date.slice(0, 4)
				: earliest,
		today.slice(0, 4)
	);
	const days = recentDays(today, HOW_MANY_DAYS);
	const months = recentMonths(today, HOW_MANY_MONTHS);
	const years = recentYears(today, firstYear).slice(0, YEARS_SHOWN);
	const oldest = yearWindow(years.at(-1)!, today).start;
	const earliest = monthWindow(firstMonth(rows, today), today).start;
	const currencies = [
		...new Set(assets.map((a) => a.currency).filter(isForeignCurrency))
	];
	const fxStart = new Date(Date.parse(earliest) - 7 * 86400000)
		.toISOString()
		.slice(0, 10);
	const [rates, fxEntries] = await Promise.all([
		loadCdiRates(earliest < oldest ? earliest : oldest, today),
		Promise.all(
			currencies.map(
				async (currency) =>
					[
						currency,
						await loadFxRates(currency, fxStart, today, supabase)
					] as const
			)
		)
	]);
	const fxRates = new Map<string, Awaited<ReturnType<typeof loadFxRates>>>(
		fxEntries
	);

	const positions = valuePositions(rows).filter(
		(position) => position.value > 0
	);

	const assetIds = assets.map((asset) => asset.id);
	const measure = (key: string, window: PeriodWindow, tolerance?: number) => {
		const result = periodReturn(
			assetIds,
			key,
			window,
			snapshots,
			events,
			quotes,
			rates,
			tolerance
		);
		// Only assets that actually held a position are worth listing.
		return {
			...result,
			assets: result.assets.filter(
				(asset) => asset.startQuantity > 0 || asset.endQuantity > 0
			)
		};
	};
	// Days and years before the quote history began measure nothing at all;
	// listing them would only add empty tabs. The current one always stays.
	const measurable = (period: PeriodReturn, index: number) =>
		index === 0 ||
		period.assets.some((asset) => !asset.unpriced && !asset.divergent);

	const labels: Record<string, AssetLabel> = {};
	for (const asset of assets) {
		labels[asset.id] = {
			label: asset.ticker ?? asset.name,
			owner: asset.owner_user_id,
			assetClass: asset.asset_class
		};
	}

	return {
		wealth: wealthHistory(rows, today, rates, undefined, fxRates),
		personalWealth: assets.some((a) => a.owner_user_id !== user.id)
			? wealthHistory(rows, today, rates, user.id, fxRates)
			: [],
		performance: await buildPerformance(rows, positions, today),
		// Passive income by month, with maturity payouts kept apart from the
		// recurring series (see monthlyPassiveIncome).
		income: monthlyPassiveIncome(events).slice(-12),
		applied: appliedSeries(
			assets as unknown as TaxAssetRow[],
			events,
			snapshots,
			quotes,
			// A full year of the pair reads better than the six months the
			// month picker offers.
			recentMonths(today, 12),
			today
		),
		days: days
			.map((day) => measure(day, dayWindow(day), DAY_TOLERANCE_DAYS))
			.filter(measurable),
		months: months.map((month) => measure(month, monthWindow(month, today))),
		years: years
			.map((year) => measure(year, yearWindow(year, today)))
			.filter(measurable),
		labels,
		currentUserId: user.id,
		owners: [...new Set(assets.map((asset) => asset.owner_user_id))]
	};
};
