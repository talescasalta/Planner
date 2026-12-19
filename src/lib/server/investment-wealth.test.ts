import { describe, it, expect } from 'vitest';
import { wealthHistory } from './investment-wealth';
import { evolution } from '../investments/wealth';
import type { EventRow } from './investment-positions';

const asset = {
	id: 'a',
	owner_user_id: 'alice',
	tax_bucket: 'acoes' as const,
	override_quantity: null,
	override_total_cost: null,
	override_date: null
};
const buy: EventRow = {
	asset_id: 'a',
	event_date: '2026-01-05',
	event_type: 'Compra',
	direction: 'credit',
	quantity: 10,
	total_value: 1000,
	unit_price: 100,
	source: 'b3_movimentacao'
};
const sale: EventRow = {
	...buy,
	event_type: 'Venda',
	direction: 'debit',
	event_date: '2026-02-10',
	quantity: 4,
	total_value: 480,
	unit_price: 120
};
const quote = (quote_date: string, price: number) => ({
	asset_id: 'a',
	quote_date,
	price
});
const rows = {
	assets: [asset],
	snapshots: [],
	events: [buy, sale],
	quotes: [quote('2026-01-30', 110), quote('2026-02-27', 120)]
};
const today = '2026-02-28';

describe('wealth history', () => {
	it('separates realized sales from the change in market value and excludes duplicate trades', () => {
		const [jan, feb] = wealthHistory(
			{ ...rows, events: [buy, sale, { ...buy, source: 'b3_negociacao' }] },
			today,
			[]
		);
		expect(jan).toMatchObject({
			opening: 0,
			purchases: 1000,
			closing: 1100,
			gain: 100
		});
		expect(feb).toMatchObject({
			opening: 1100,
			withdrawals: 480,
			closing: 720,
			gain: 100,
			realized: 80
		});
		expect(evolution([jan, feb], 0).at(-1)).toMatchObject({
			base: 520,
			gains: 200,
			adjustments: 0,
			contributions: 520
		});
		expect(evolution([jan, feb], 1)[0]).toMatchObject({
			base: 620,
			gains: 100,
			contributions: -480
		});
	});
	it('separates paid income from contributions and retains losses', () => {
		const payouts = [
			'Dividendo',
			'Juros Sobre Capital Próprio',
			'Rendimento'
		].map((event_type) => ({
			...buy,
			event_type,
			quantity: null,
			total_value: 10
		}));
		const [m] = wealthHistory(
			{ ...rows, events: [buy, ...payouts], quotes: [quote('2026-01-31', 90)] },
			'2026-01-31',
			[]
		);
		expect(m).toMatchObject({
			purchases: 1000,
			withdrawals: 0,
			dividends: 10,
			interest: 10,
			otherIncome: 10,
			gain: -70
		});
		expect(evolution([m], 0)[0]).toMatchObject({
			contributions: 1000,
			base: 970,
			gains: -70,
			closing: 900
		});
	});
	it('keeps an unexplained snapshot out of profit and avoids inventing cost', () => {
		const snapshots = [
			{
				asset_id: 'a',
				snapshot_date: '2026-01-30',
				quantity: 10,
				close_price: 110,
				net_value: 1100
			}
		];
		const series = wealthHistory(
			{ ...rows, events: [sale], snapshots },
			today,
			[]
		);
		expect(series[0]).toMatchObject({ gain: 0, gaps: 1, closing: 1100 });
		expect(series[1].realized).toBeNull();
		expect(evolution(series, 0)[1].adjustments).toBe(1100);
	});
	it('does not count stale quotes or redemptions with no purchase as profit', () => {
		const stale = wealthHistory(
			{ ...rows, quotes: rows.quotes.slice(0, 1) },
			today,
			[]
		);
		expect(stale[1]).toMatchObject({ gain: 0, gaps: 1, rate: null });
		const [unmatched] = wealthHistory({ ...rows, events: [sale] }, today, []);
		expect(unmatched).toMatchObject({
			gain: 0,
			gaps: 1,
			withdrawals: 480,
			realized: null
		});
	});
	it('can measure a full sale without a closing quote', () => {
		const [, m] = wealthHistory(
			{
				...rows,
				quotes: rows.quotes.slice(0, 1),
				events: [buy, { ...sale, quantity: 10, total_value: 1200 }]
			},
			today,
			[]
		);
		expect(m).toMatchObject({ closing: 0, gain: 100, realized: 200, gaps: 0 });
	});
	it('isolates owners before calculating the timeline', () => {
		const both = {
			assets: [asset, { ...asset, id: 'b', owner_user_id: 'bob' }],
			events: [buy, { ...buy, asset_id: 'b', event_date: '2026-02-05' }],
			snapshots: [],
			quotes: [...rows.quotes, { ...rows.quotes[1], asset_id: 'b' }]
		};
		expect(wealthHistory(both, today, [])[1].closing).toBe(2400);
		expect(wealthHistory(both, today, [], 'bob').map((m) => m.closing)).toEqual(
			[1200]
		);
		expect(wealthHistory(both, today, [], 'other')).toEqual([]);
	});
	it('compounds published CDI only within the month and flags missing history', () => {
		const rates = [
			{ date: '2026-01-01', rate: 1 },
			{ date: '2026-01-02', rate: 2 }
		];
		expect(wealthHistory(rows, '2026-01-05', rates)[0].cdi).toBeCloseTo(0.0302);
		expect(wealthHistory(rows, today, rates)[0].cdi).toBeNull();
	});
});
