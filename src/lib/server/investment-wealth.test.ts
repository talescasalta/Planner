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
it('reconciles a newly priced holding alongside measured losses and cash payouts', () => {
	const b = { ...asset, id: 'b' };
	const events = [
		buy,
		{ ...buy, asset_id: 'b' },
		{
			...buy,
			event_type: 'Dividendo',
			event_date: '2026-02-13',
			quantity: null,
			total_value: 20
		},
		{ ...buy, event_date: '2026-02-16', quantity: 1, total_value: 100 }
	];
	const quotes = [
		quote('2026-01-30', 110),
		quote('2026-02-27', 100),
		{ ...quote('2026-02-27', 140), asset_id: 'b' }
	];
	const history = wealthHistory(
		{ ...rows, assets: [asset, b], events, quotes },
		today,
		[]
	);
	const [feb] = evolution(history, 1);
	expect(feb).toMatchObject({
		opening: 1100,
		closing: 2500,
		change: 1400,
		contributions: 100,
		payouts: 20,
		gains: -80,
		adjustments: 1400
	});
	expect(feb.issues).toEqual([
		{
			assetId: 'b',
			reason: 'Sem cotação recente no início',
			opening: null,
			closing: 1400,
			netFlow: 0,
			amount: 1400
		}
	]);
	expect(
		feb.opening + feb.contributions + feb.gains - feb.payouts + feb.adjustments
	).toBe(feb.closing);
	const all = evolution(history, 0).at(-1)!;
	expect(all.adjustments).toBe(
		history.flatMap((m) => m.issues).reduce((n, g) => n + g.amount, 0)
	);
});

it('itemizes a stale closing price separately from a withdrawal', () => {
	const [, feb] = wealthHistory(
		{ ...rows, quotes: rows.quotes.slice(0, 1) },
		today,
		[]
	);
	expect(feb.issues).toEqual([
		{
			assetId: 'a',
			reason: 'Sem cotação recente no fim',
			opening: 1100,
			closing: null,
			netFlow: -480,
			amount: -620
		}
	]);
});

it('distinguishes missing movements from a change in quote coverage', () => {
	const snapshots = [
		{
			asset_id: 'a',
			snapshot_date: '2026-02-20',
			quantity: 15,
			net_value: 1800,
			close_price: 120
		}
	];
	const [, feb] = wealthHistory(
		{
			...rows,
			events: [buy],
			snapshots: [
				{
					...snapshots[0],
					snapshot_date: '2026-01-30',
					quantity: 10,
					close_price: 110
				},
				...snapshots
			]
		},
		today,
		[]
	);
	expect(feb.issues[0]).toMatchObject({
		reason: 'Quantidade não conciliada com as movimentações',
		amount: 700
	});
});
it('rebuilds the Wise opening mark and separates USD return from FX and rescues', () => {
	const deposit = {
		...buy,
		source: 'wise_extrato' as const,
		event_date: '2026-01-05',
		quantity: 10,
		total_value: 500,
		native_total_value: 100
	};
	const redeem = {
		...sale,
		source: 'wise_extrato' as const,
		event_date: '2026-02-28',
		quantity: 2,
		total_value: 156,
		native_total_value: 26
	};
	const marks = [
		{ ...quote('2026-01-05', 50), native_price: 10, source: 'wise' },
		{ ...quote('2026-02-28', 78), native_price: 13, source: 'wise' }
	];
	const foreignRows = {
		...rows,
		assets: [{ ...asset, currency: 'USD' }],
		events: [deposit, redeem],
		quotes: marks
	};
	const fx = new Map([
		[
			'USD',
			[
				{ date: '2026-01-30', rate: 5 },
				{ date: '2026-02-27', rate: 6 }
			]
		]
	]);
	const [, feb] = wealthHistory(foreignRows, today, [], undefined, fx);
	const usd = feb.foreign![0];
	expect(feb).toMatchObject({ gaps: 0, closing: 624, withdrawals: 156 });
	expect(usd).toMatchObject({
		currency: 'USD',
		closing: 104,
		withdrawals: 26,
		deposits: 0,
		estimated: true
	});
	expect(usd.opening).toBeGreaterThan(100);
	expect(usd.gain).toBeCloseTo(130 - usd.opening!);
	expect(usd.gainBrl).toBeCloseTo(usd.gain! * 6);
	expect(usd.gainBrl! + usd.fxEffect!).toBeCloseTo(feb.gain);
	const missing = wealthHistory(
		{ ...foreignRows, quotes: marks.slice(1) },
		today,
		[],
		undefined,
		fx
	)[1];
	expect(missing.issues[0]).toMatchObject({ opening: null, closing: 624 });
	expect(missing.foreign![0]).toMatchObject({ gain: null, fxEffect: null });
});

describe('B3 monthly boundaries', () => {
	const listed = { ...asset, product_key: 'TEST11', currency: 'BRL' };
	const settlement = {
		...buy,
		event_date: '2026-01-24',
		event_type: 'Transferência - Liquidação'
	};
	const portfolio = {
		...rows,
		assets: [listed],
		events: [settlement],
		quotes: [quote('2026-02-27', 110)]
	};
	it('shares the execution estimate across adjacent months until a quote arrives', () => {
		const [jan, feb] = wealthHistory(portfolio, today, []);
		expect(jan).toMatchObject({
			closing: 1000,
			gaps: 0,
			gain: 0,
			estimates: [{ method: 'liquidação', date: settlement.event_date }]
		});
		expect(feb).toMatchObject({ opening: 1000, gain: 100, gaps: 0 });
		const [priced] = wealthHistory(
			{ ...portfolio, quotes: rows.quotes },
			today,
			[]
		);
		expect(priced.closing).toBe(1100);
		expect(priced.estimates).toBeUndefined();
	});
	it('rejects stale, inconsistent or unconfirmed executions', () => {
		for (const changes of [
			{ event_date: '2026-01-18' },
			{ total_value: 1020 },
			{ unit_price: null },
			{ source: 'manual' as const }
		]) {
			expect(
				wealthHistory(
					{ ...portfolio, events: [{ ...settlement, ...changes }] },
					today,
					[]
				)[0].gaps
			).toBe(1);
		}
	});
	it('marks only the remaining CDB balance at a same-day redemption price', () => {
		const redemption = {
			...sale,
			event_type: 'RESGATE ANTECIPADO',
			event_date: '2026-01-31'
		};
		const bank = {
			...portfolio,
			assets: [{ ...listed, product_key: 'CDB:TEST' }],
			events: [buy, redemption]
		};
		const [jan] = wealthHistory(bank, today, []);
		expect(jan).toMatchObject({
			closing: 720,
			gain: 200,
			gaps: 0,
			estimates: [{ method: 'resgate' }]
		});
		expect(
			wealthHistory(
				{ ...bank, events: [buy, { ...redemption, event_date: '2026-01-30' }] },
				today,
				[]
			)[0].gaps
		).toBe(1);
	});
	it('matches only complete cashless rights expirations', () => {
		const transfer = {
			...buy,
			event_type: 'Transferência',
			unit_price: null,
			total_value: null
		};
		const expired = {
			...transfer,
			event_type: 'Direitos de Subscrição - Não Exercido',
			direction: 'debit' as const,
			event_date: '2026-01-22',
			quantity: 13
		};
		const check = (event: EventRow) =>
			wealthHistory(
				{
					...portfolio,
					events: [transfer, { ...transfer, quantity: 3 }, event]
				},
				today,
				[]
			)[0];
		expect(check(expired)).toMatchObject({
			gaps: 0,
			purchases: 0,
			withdrawals: 0,
			gain: 0
		});
		expect(check({ ...expired, quantity: 12 }).gaps).toBe(1);
		expect(check({ ...expired, event_date: '2026-02-02' }).gaps).toBe(1);
	});
});
