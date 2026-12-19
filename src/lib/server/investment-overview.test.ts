import { describe, expect, it, vi } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/types/database';

// This module reaches the CDI loader through its import chain, which builds
// the admin client at load time. Stub it so the suite needs no credentials.
vi.mock('$lib/server/supabase', () => ({ supabaseAdmin: { from: vi.fn() } }));
vi.mock('./investment-cdi', () => ({ loadCdiRates: async () => [] }));
import {
	buildOverview,
	loadOverviewRows,
	lastQuoteDate,
	lastSnapshotDate,
	loadInvestmentRows,
	valuePositions,
	type InvestmentRows
} from './investment-overview';
import type { QuoteRow, SnapshotRow } from './investment-positions';

// A Supabase stub that counts how many times each table was queried, so the
// request-scoped sharing can be asserted rather than assumed.
function stubClient() {
	const calls: string[] = [];
	const client = {
		from(table: string) {
			calls.push(table);
			const builder = {
				select: () => builder,
				eq: () => builder,
				in: () => builder,
				order: () => builder,
				range: () => builder,
				then: (resolve: (value: { data: unknown[]; error: null }) => unknown) =>
					Promise.resolve({ data: [], error: null }).then(resolve)
			};
			return builder;
		}
	} as unknown as SupabaseClient<Database>;
	return { client, calls };
}

describe('loadInvestmentRows', () => {
	it('rejects a failed middle page without exposing the database error', async () => {
		const client = {
			from(table: string) {
				let offset = 0;
				const builder = {
					select: () => builder,
					eq: () => builder,
					order: () => builder,
					range: (from: number) => {
						offset = from;
						return builder;
					},
					then: (resolve: (value: unknown) => unknown) =>
						Promise.resolve(
							table === 'investment_events' && offset === 1000
								? { data: null, error: { message: 'private database detail' } }
								: {
										data:
											table === 'investment_events' && offset === 0
												? Array(1000).fill({})
												: [],
										error: null
									}
						).then(resolve)
				};
				return builder;
			}
		} as unknown as SupabaseClient<Database>;
		await expect(loadInvestmentRows(client, 'household-1')).rejects.toThrow(
			'Não foi possível carregar os investimentos.'
		);
	});

	it('filters by requested assets after reading without an unbounded in filter', async () => {
		const filters: Array<[string, unknown]> = [];
		const client = {
			from(table: string) {
				const data =
					table === 'investment_assets'
						? [{ id: 'a' }, { id: 'b' }]
						: table === 'investment_events' || table === 'investment_quotes'
							? [
									{ asset_id: 'a', source: 'manual' },
									{ asset_id: 'b', source: 'manual' }
								]
							: [];
				const builder = {
					select: () => builder,
					eq: (column: string, value: unknown) => {
						filters.push([column, value]);
						return builder;
					},
					order: () => builder,
					range: () => builder,
					then: (resolve: (value: unknown) => unknown) =>
						Promise.resolve({ data, error: null }).then(resolve)
				};
				return builder;
			}
		} as unknown as SupabaseClient<Database>;
		const rows = await loadInvestmentRows(client, 'household-1', [
			'a',
			...Array.from({ length: 100 }, (_, index) => `missing-${index}`)
		]);
		expect(rows.assets.map((asset) => asset.id)).toEqual(['a']);
		expect(rows.events.map((event) => event.asset_id)).toEqual(['a']);
		expect(rows.quotes.map((quote) => quote.asset_id)).toEqual(['a']);
		expect(filters).toEqual(Array(4).fill(['household_id', 'household-1']));
	});

	it('narrows event and quote queries for small asset lists', async () => {
		const filters: Array<[string, unknown]> = [];
		const client = {
			from(table: string) {
				const builder = {
					select: () => builder,
					eq: () => builder,
					in: (column: string, ids: string[]) => {
						filters.push([table + '.' + column, ids]);
						return builder;
					},
					order: () => builder,
					range: () => builder,
					then: (resolve: (value: unknown) => unknown) =>
						Promise.resolve({ data: [], error: null }).then(resolve)
				};
				return builder;
			}
		} as unknown as SupabaseClient<Database>;
		await loadInvestmentRows(client, 'household-1', ['a']);
		expect(filters).toEqual([
			['investment_events.asset_id', ['a']],
			['investment_quotes.asset_id', ['a']]
		]);
	});

	it('reads the four tables once and shares the result within a request', async () => {
		const { client, calls } = stubClient();

		const [first, second] = await Promise.all([
			loadInvestmentRows(client, 'household-1'),
			loadInvestmentRows(client, 'household-1')
		]);

		expect(calls).toHaveLength(4);
		expect(first).toBe(second);
	});

	it('does not share across households or with a by-id read', async () => {
		const { client, calls } = stubClient();

		await loadInvestmentRows(client, 'household-1');
		await loadInvestmentRows(client, 'household-2');
		await loadInvestmentRows(client, 'household-1', ['asset-1']);

		expect(calls).toHaveLength(12);
	});

	it('keeps separate requests separate', async () => {
		const first = stubClient();
		const second = stubClient();

		await loadInvestmentRows(first.client, 'household-1');
		await loadInvestmentRows(second.client, 'household-1');

		expect(first.calls).toHaveLength(4);
		expect(second.calls).toHaveLength(4);
	});
});

const snapshot = (
	assetId: string,
	date: string,
	quantity: number,
	price: number | null,
	netValue?: number
): SnapshotRow =>
	({
		asset_id: assetId,
		snapshot_date: date,
		quantity,
		close_price: price,
		net_value: netValue ?? (price === null ? 0 : quantity * price)
	}) as SnapshotRow;

const quote = (
	assetId: string,
	date: string,
	price: number,
	source: string
): QuoteRow =>
	({ asset_id: assetId, quote_date: date, price, source }) as QuoteRow;

it('keeps the monthly summary equivalent with bounded per-asset prices and an independent full series', async () => {
	const today = '2026-01-15';
	const history = [
		quote('a', '2025-09-01', 8, 'snapshot'),
		quote('a', '2025-12-30', 10, 'snapshot'),
		quote('a', '2026-01-03', 11, 'yahoo'),
		quote('a', '2026-01-10', 12, 'snapshot'),
		quote('a', '2026-01-20', 13, 'snapshot')
	];
	const requests: URL[] = [];
	const db = createClient('https://fixture.invalid', 'fake', {
		global: {
			fetch: async (input) => {
				const url = new URL(String(input));
				requests.push(url);
				if (url.searchParams.get('select')?.includes('opening:'))
					return Response.json([
						{
							id: 'a',
							opening: [history[1]],
							closing: [history[3]],
							latest: [history[4]],
							market: [history[2]]
						}
					]);
				if (url.pathname.endsWith('/investment_assets'))
					return Response.json([{ id: 'a', owner_user_id: 'owner' }]);
				if (url.pathname.endsWith('/investment_snapshots'))
					return Response.json([snapshot('a', '2025-12-01', 3, 8)]);
				if (url.pathname.endsWith('/investment_quotes'))
					return Response.json(history);
				return Response.json([]);
			}
		}
	});
	const compact = await loadOverviewRows(db, 'group', today);
	expect(await loadOverviewRows(db, 'group', today)).toBe(compact);
	expect(requests).toHaveLength(4);
	const params = requests.find((u) =>
		u.searchParams.has('opening.limit')
	)!.searchParams;
	for (const alias of ['opening', 'closing', 'latest', 'market']) {
		expect(params.get(alias + '.limit')).toBe('1');
		expect(params.get(alias + '.order')).toBe('quote_date.desc');
		expect(params.get(alias + '.household_id')).toBe('eq.group');
	}
	expect(params.get('opening.quote_date')).toBe('lte.2025-12-31');
	expect(params.get('closing.quote_date')).toBe('lte.' + today);
	expect(params.get('market.source')).toBe('neq.snapshot');
	const full = await loadInvestmentRows(db, 'group');
	expect(full.quotes).toHaveLength(5);
	expect(compact.quotes).toHaveLength(4);
	const summary = await buildOverview(compact, today);
	expect(summary).toMatchObject({
		totalValue: 39,
		lastQuoteDate: '2026-01-03'
	});
	expect(summary).toEqual(await buildOverview(full, today));
});

describe('valuePositions', () => {
	it('values a holding at its freshest price', () => {
		const rows = {
			assets: [{ id: 'a1' }],
			snapshots: [snapshot('a1', '2026-08-01', 10, 20)],
			events: [],
			quotes: [quote('a1', '2026-08-20', 25, 'yahoo')]
		} as unknown as InvestmentRows;

		const [position] = valuePositions(rows);

		expect(position.quantity).toBe(10);
		expect(position.price).toBe(25);
		expect(position.value).toBe(250);
	});

	// Fixed income has no published quote, so the snapshot's own net value is
	// what keeps it in the patrimony instead of vanishing at zero.
	it('falls back to the price implied by the snapshot', () => {
		const rows = {
			assets: [{ id: 'a1' }],
			snapshots: [snapshot('a1', '2026-08-01', 10, null, 500)],
			events: [],
			quotes: []
		} as unknown as InvestmentRows;

		const [position] = valuePositions(rows);

		expect(position.price).toBe(50);
		expect(position.value).toBe(500);
	});

	it('reports no price when nothing values the asset at all', () => {
		const rows = {
			assets: [{ id: 'a1' }],
			snapshots: [],
			events: [],
			quotes: []
		} as unknown as InvestmentRows;

		const [position] = valuePositions(rows);

		expect(position.price).toBeNull();
		expect(position.value).toBe(0);
	});
});

describe('freshness dates', () => {
	it('ignores snapshot-sourced quotes when reporting the last priced day', () => {
		const quotes = [
			quote('a1', '2026-08-31', 10, 'snapshot'),
			quote('a1', '2026-08-28', 11, 'yahoo')
		];

		expect(lastQuoteDate(quotes)).toBe('2026-08-28');
		expect(
			lastQuoteDate([quote('a1', '2026-08-31', 10, 'snapshot')])
		).toBeNull();
	});

	it('reports the newest reconciliation date', () => {
		const snapshots = [
			snapshot('a1', '2026-07-31', 1, 1),
			snapshot('a2', '2026-08-31', 1, 1)
		];

		expect(lastSnapshotDate(snapshots)).toBe('2026-08-31');
		expect(lastSnapshotDate([])).toBeNull();
	});
});
