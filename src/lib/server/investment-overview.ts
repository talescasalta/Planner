import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/types/database';
import {
	closeAbsentPositions,
	deriveQuantity,
	latestPrice,
	type EventRow,
	type QuoteRow,
	type SnapshotRow
} from '$lib/server/investment-positions';
import { loadCdiRates } from '$lib/server/investment-cdi';
import {
	monthReturn,
	monthWindow,
	recentMonths
} from '$lib/server/investment-monthly';
import type { TaxBucket } from '$lib/server/investment-assets';
import { selectAllStrict } from '$lib/server/supabase-paging';

// The four tables every investment view reads, loaded once per request with
// the user's own client so RLS stays the authority, and the derived numbers
// the section header shows on every tab.

interface InvestmentAssetRow {
	id: string;
	owner_user_id: string;
	asset_class: string;
	currency: string;
	ticker: string | null;
	name: string;
	product_key: string;
	tax_bucket: TaxBucket;
	cnpj: string | null;
	override_quantity: number | null;
	override_total_cost: number | null;
	override_date: string | null;
	issue_date: string | null;
	maturity_date: string | null;
	index_type: string | null;
	index_percent: number | null;
	index_spread: number | null;
}

export interface InvestmentRows {
	assets: InvestmentAssetRow[];
	snapshots: SnapshotRow[];
	events: EventRow[];
	quotes: QuoteRow[];
}

const ASSET_COLUMNS =
	'id, owner_user_id, asset_class, currency, ticker, name, product_key, tax_bucket, cnpj, override_quantity, override_total_cost, override_date, issue_date, maturity_date, index_type, index_percent, index_spread';

// The layout load and the page load run in parallel on the same request and
// want the same four tables. Keying the in-flight promise by the request's own
// Supabase client (hooks builds one per request) lets the second caller join
// the first instead of repeating the reads; the entry dies with the client.
const inFlight = new WeakMap<
	SupabaseClient<Database>,
	Map<string, Promise<InvestmentRows>>
>();

export function loadInvestmentRows(
	supabase: SupabaseClient<Database>,
	householdId: string,
	assetIds?: string[]
): Promise<InvestmentRows> {
	// Only the whole-household read is shared; a by-id read is a different set.
	if (assetIds?.length === 0)
		return Promise.resolve({
			assets: [],
			snapshots: [],
			events: [],
			quotes: []
		});
	if (assetIds) return fetchInvestmentRows(supabase, householdId, assetIds);

	return sharedRows(supabase, householdId);
}

export function loadOverviewRows(
	supabase: SupabaseClient<Database>,
	householdId: string,
	today: string
) {
	return sharedRows(supabase, householdId, today);
}

function sharedRows(
	supabase: SupabaseClient<Database>,
	householdId: string,
	today?: string
) {
	const key = today ? householdId + ':' + today : householdId;
	const perClient =
		inFlight.get(supabase) ?? new Map<string, Promise<InvestmentRows>>();
	inFlight.set(supabase, perClient);
	const cached = perClient.get(key);
	if (cached) return cached;

	const pending = fetchInvestmentRows(supabase, householdId, undefined, today);
	perClient.set(key, pending);
	return pending;
}

// The header needs two monthly closing prices, the current valuation and
// the most recent market update. Each limit applies per asset, including
// illiquid assets whose last quote predates the current month.
async function overviewQuotes(
	db: SupabaseClient<Database>,
	householdId: string,
	today: string
) {
	const { start, end } = monthWindow(today.slice(0, 7), today);
	const aliases = ['opening', 'closing', 'latest', 'market'] as const;
	const fields = aliases
		.map(
			(alias) => alias + ':investment_quotes(asset_id,quote_date,price,source)'
		)
		.join(',');
	const rows = await selectAllStrict<unknown>(
		'investment_quotes',
		(from, to) => {
			const query = db
				.from('investment_assets')
				.select('id,' + fields)
				.eq('household_id', householdId)
				.order('id')
				.range(from, to)
				.lte('opening.quote_date', start)
				.lte('closing.quote_date', end)
				.neq('market.source', 'snapshot');
			for (const referencedTable of aliases) {
				query
					.eq(referencedTable + '.household_id', householdId)
					.order('quote_date', { referencedTable, ascending: false })
					.limit(1, { referencedTable });
			}
			return query;
		}
	);
	return rows.flatMap((row) => {
		const marks = row as Record<(typeof aliases)[number], QuoteRow[]>;
		const unique = new Map<string, QuoteRow>();
		for (const alias of aliases)
			for (const quote of marks[alias]) unique.set(quote.quote_date, quote);
		return [...unique.values()];
	});
}

async function fetchInvestmentRows(
	supabase: SupabaseClient<Database>,
	householdId: string,
	assetIds?: string[],
	today?: string
): Promise<InvestmentRows> {
	// Keep ordinary detail queries narrow without sending an oversized URL.
	const boundedIds = assetIds && assetIds.length <= 100 ? assetIds : null;
	// Every table is read in full and ordered by its primary key, which is what
	// keeps the paged ranges from repeating or skipping rows.
	const [assets, snapshots, events, quotes] = await Promise.all([
		selectAllStrict<InvestmentAssetRow>('investment_assets', (from, to) =>
			supabase
				.from('investment_assets')
				.select(ASSET_COLUMNS)
				.eq('household_id', householdId)
				.order('id')
				.range(from, to)
		),
		selectAllStrict<SnapshotRow>('investment_snapshots', (from, to) =>
			supabase
				.from('investment_snapshots')
				.select('asset_id, snapshot_date, quantity, close_price, net_value')
				.eq('household_id', householdId)
				.order('id')
				.range(from, to)
		),
		selectAllStrict<EventRow>('investment_events', (from, to) => {
			const query = supabase
				.from('investment_events')
				.select(
					'asset_id, event_date, event_type, direction, quantity, unit_price, total_value, native_total_value, source'
				)
				.eq('household_id', householdId)
				.order('id')
				.range(from, to);
			return boundedIds ? query.in('asset_id', boundedIds) : query;
		}),
		today
			? overviewQuotes(supabase, householdId, today)
			: selectAllStrict<QuoteRow>('investment_quotes', (from, to) => {
					const query = supabase
						.from('investment_quotes')
						.select('asset_id, quote_date, price, native_price, source')
						.eq('household_id', householdId)
						.order('id')
						.range(from, to);
					return boundedIds ? query.in('asset_id', boundedIds) : query;
				})
	]).catch(() => {
		throw new Error('Não foi possível carregar os investimentos.');
	});

	// Closing a ghost position needs every posição date of its owner, so assets
	// and snapshots are read whole even for a by-id request, and narrowed here.
	const closed = [
		...snapshots,
		...closeAbsentPositions(assets, snapshots, events)
	];
	if (!assetIds) return { assets, snapshots: closed, events, quotes };
	const wanted = new Set(assetIds);
	return {
		assets: assets.filter((asset) => wanted.has(asset.id)),
		snapshots: closed.filter((snapshot) => wanted.has(snapshot.asset_id)),
		events: events.filter((event) => wanted.has(event.asset_id)),
		quotes: quotes.filter((quote) => wanted.has(quote.asset_id))
	};
}

export interface PositionValue {
	assetId: string;
	quantity: number;
	price: number | null;
	priceDate: string | null;
	value: number;
	unknownEventTypes: string[];
}

// Quantity from the last snapshot plus later events, valued at the freshest
// price we have. Zero when no price exists — the caller decides how to flag it.
export function valuePositions(rows: InvestmentRows): PositionValue[] {
	return rows.assets.map((asset) => {
		const derived = deriveQuantity(asset.id, rows.snapshots, rows.events);
		const price = latestPrice(asset.id, rows.quotes, rows.snapshots);
		return {
			assetId: asset.id,
			quantity: derived.quantity,
			price: price?.price ?? null,
			priceDate: price?.date ?? null,
			value: price ? derived.quantity * price.price : 0,
			unknownEventTypes: derived.unknownEventTypes
		};
	});
}

// Newest date the cron actually priced something; snapshot-sourced quotes are
// the B3 file's own date and say nothing about freshness.
export function lastQuoteDate(quotes: QuoteRow[]): string | null {
	return quotes.reduce<string | null>(
		(latest, quote) =>
			quote.source !== 'snapshot' && (!latest || quote.quote_date > latest)
				? quote.quote_date
				: latest,
		null
	);
}

export function lastSnapshotDate(snapshots: SnapshotRow[]): string | null {
	return snapshots.reduce<string | null>(
		(latest, snapshot) =>
			!latest || snapshot.snapshot_date > latest
				? snapshot.snapshot_date
				: latest,
		null
	);
}

export interface InvestmentOverview {
	hasData: boolean;
	totalValue: number;
	positionsCount: number;
	month: string;
	monthGain: number;
	monthReturnRate: number | null;
	monthPercentOfCdi: number | null;
	monthUnpricedCount: number;
	lastQuoteDate: string | null;
	lastSnapshotDate: string | null;
	cdiThrough: string | null;
	cdiEstimatedFrom: string | null;
	cdiStale: boolean;
	monthEnd: string;
}

export const EMPTY_OVERVIEW: InvestmentOverview = {
	hasData: false,
	totalValue: 0,
	positionsCount: 0,
	month: '',
	monthGain: 0,
	monthReturnRate: null,
	monthPercentOfCdi: null,
	monthUnpricedCount: 0,
	lastQuoteDate: null,
	lastSnapshotDate: null,
	cdiThrough: null,
	cdiEstimatedFrom: null,
	cdiStale: false,
	monthEnd: ''
};

// The strip under the tabs: total, how the running month is going, and how
// fresh the inputs are. Computed from the same functions the pages use, so the
// header never disagrees with the tab below it.
export async function buildOverview(
	rows: InvestmentRows,
	today: string
): Promise<InvestmentOverview> {
	const positions = valuePositions(rows).filter((p) => p.quantity > 0);
	if (positions.length === 0) return EMPTY_OVERVIEW;

	const [month] = recentMonths(today, 1);
	const rates = await loadCdiRates(`${month}-01`, today);
	const current = monthReturn(
		rows.assets.map((asset) => asset.id),
		month,
		today,
		rows.snapshots,
		rows.events,
		rows.quotes,
		rates
	);

	return {
		hasData: true,
		totalValue: positions.reduce((sum, p) => sum + p.value, 0),
		positionsCount: positions.length,
		month,
		monthGain: current.gain,
		monthReturnRate: current.returnRate,
		monthPercentOfCdi: current.percentOfCdi,
		monthUnpricedCount: current.unpricedCount,
		lastQuoteDate: lastQuoteDate(rows.quotes),
		lastSnapshotDate: lastSnapshotDate(rows.snapshots),
		cdiThrough: current.cdiThrough,
		cdiEstimatedFrom: current.cdiEstimatedFrom,
		cdiStale: current.cdiStale,
		monthEnd: current.end
	};
}
