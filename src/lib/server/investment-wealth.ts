import { recentFx, wiseMark } from './investment-wise-wealth';
import { executionMark, withoutExpiredRights } from './investment-wealth-b3';
import type { FxRate } from './fx-rates';
import {
	classifyEvent,
	deriveQuantity,
	restatementGap,
	type EventRow,
	type SnapshotRow,
	type QuoteRow
} from './investment-positions';
import {
	monthWindow,
	recentMonths,
	modifiedDietz,
	type PeriodWindow
} from './investment-monthly';
import { computeCostBasis, type TaxAssetRow } from './investment-tax';
import { cdiFactor, type CdiRate } from './investment-returns';
import { income, type WealthMonth } from '../investments/wealth';

interface Rows {
	assets: (TaxAssetRow & {
		owner_user_id: string;
		currency?: string;
		product_key?: string;
	})[];
	events: EventRow[];
	snapshots: SnapshotRow[];
	quotes: QuoteRow[];
}
type Flow = { date: string; amount: number; native?: number };
function empty(month: string): WealthMonth {
	return {
		month,
		opening: 0,
		closing: 0,
		purchases: 0,
		withdrawals: 0,
		dividends: 0,
		interest: 0,
		otherIncome: 0,
		realized: 0,
		gain: 0,
		gaps: 0,
		issues: [],
		measured: 0,
		rate: null,
		cdi: null
	};
}
function group<T extends { asset_id: string }>(rows: T[]) {
	const groups = new Map<string, T[]>();
	for (const row of rows) {
		const list = groups.get(row.asset_id) ?? [];
		list.push(row);
		groups.set(row.asset_id, list);
	}
	return groups;
}

function cashEvent(event: EventRow) {
	const effect = classifyEvent(event);
	if (effect === 'unknown') return 'invalid';
	if (effect === 'quantity' && event.quantity === null) return 'invalid';
	if (effect !== 'quantity' && effect !== 'cost_basis' && effect !== 'income')
		return null;
	if (effect !== 'quantity' && event.direction !== 'credit') return 'invalid';
	return effect;
}
function signedNative(event: EventRow, amount: number) {
	const native = Number(event.native_total_value);
	return native > 0 ? Math.sign(amount) * native : undefined;
}
function movements(events: EventRow[], m: WealthMonth) {
	const flows: Flow[] = [];
	let delta = 0,
		invalid = false;
	for (const event of events) {
		const effect = cashEvent(event);
		if (effect === 'invalid') {
			invalid = true;
			continue;
		}
		if (!effect) continue;
		const sign = event.direction === 'credit' ? 1 : -1;
		if (effect === 'quantity') delta += sign * Number(event.quantity);
		const value = event.total_value ?? 0;
		if (!value) {
			if (
				!/desdobro|grupamento|bonifica|fração em ativos/i.test(event.event_type)
			)
				invalid = true;
			continue;
		}
		const amount = effect === 'quantity' ? sign * value : -value;
		flows.push({
			date: event.event_date,
			amount,
			native: signedNative(event, amount)
		});
		if (effect === 'income') addIncome(m, event.event_type, value);
		else if (amount > 0) m.purchases += amount;
		else m.withdrawals -= amount;
	}
	return { flows, delta, invalid };
}
function addIncome(m: WealthMonth, type: string, value: number) {
	if (/dividendo/i.test(type)) m.dividends += value;
	else if (/juros/i.test(type)) m.interest += value;
	else m.otherIncome += value;
}

function prepare(
	asset: Rows['assets'][number],
	events: EventRow[],
	snapshots: SnapshotRow[],
	quotes: QuoteRow[],
	fx: FxRate[]
) {
	const settled = withoutExpiredRights(
		events
			.filter((e) => e.source !== 'b3_negociacao')
			.sort((a, b) => a.event_date.localeCompare(b.event_date))
	);
	const marks = quotes.slice();
	for (const s of snapshots) {
		if (s.quantity > 0)
			marks.push({
				asset_id: asset.id,
				quote_date: s.snapshot_date,
				price: s.close_price ?? s.net_value / s.quantity
			});
	}
	marks.sort((a, b) => a.quote_date.localeCompare(b.quote_date));
	const { sales } = computeCostBasis(asset, settled);
	const wise =
		asset.currency &&
		asset.currency !== 'BRL' &&
		settled.some((e) => e.source === 'wise_extrato');
	const anchors = wise
		? marks.filter((q) => q.source === 'wise' && Number(q.native_price) > 0)
		: [];
	return { asset, settled, snapshots, marks, sales, wise, anchors, fx };
}
type Holding = ReturnType<typeof prepare>;
function mark(h: Holding, date: string) {
	const q = deriveQuantity(h.asset.id, h.snapshots, h.settled, date).quantity;
	if (!q)
		return {
			quantity: 0,
			trade: undefined,
			value: 0,
			native: 0,
			fx: recentFx(h.fx, date),
			estimated: false
		};
	if (h.wise) {
		const quote = wiseMark(h.marks, h.anchors, h.fx, date);
		return {
			quantity: q,
			value: quote ? q * quote.brl : null,
			trade: undefined,
			native: quote ? q * quote.native : null,
			fx: quote?.fx ?? null,
			estimated: quote?.estimated ?? false
		};
	}
	return domesticMark(h, date, q);
}

function domesticMark(h: Holding, date: string, q: number) {
	const last = h.marks.findLast((row) => row.quote_date <= date);
	const usable =
		last &&
		last.price > 0 &&
		Date.parse(date) - Date.parse(last.quote_date) <= 12 * 86400000;
	const trade =
		usable || h.asset.currency !== 'BRL'
			? undefined
			: executionMark(h.settled, h.asset.product_key ?? '', date);
	return {
		quantity: q,
		value: usable ? q * last.price : trade ? q * trade.price : null,
		native: null,
		fx: null,
		estimated: !!trade,
		trade
	};
}

function realizedGain(
	h: Holding,
	window: PeriodWindow,
	opening: number,
	withdrawals: number
) {
	if (!withdrawals) return 0;
	const sales = h.sales.filter(
		(s) => s.date > window.start && s.date <= window.end
	);
	if (!sales.length || sales.some((s) => s.missingCost || s.costBasis <= 0))
		return null;
	if (
		Math.abs(sales.reduce((n, s) => n + s.saleValue, 0) - withdrawals) > 0.005
	)
		return null;
	const asset = h.asset;
	const seeded =
		asset.override_date && asset.override_date > window.start
			? { ...asset, override_quantity: null, override_total_cost: null }
			: asset;
	const { cost } = computeCostBasis(
		seeded,
		h.settled.filter((e) => e.event_date <= window.start)
	);
	if (
		Math.abs(cost.quantity - opening) > 1e-7 ||
		(opening > 0 && cost.totalCost <= 0)
	)
		return null;
	return sales.reduce((n, s) => n + s.gain, 0);
}

function gapReason(
	h: Holding,
	window: PeriodWindow,
	move: ReturnType<typeof movements>,
	start: ReturnType<typeof mark>,
	end: ReturnType<typeof mark>
) {
	const reasons: string[] = [];
	if (start.value === null) reasons.push('Sem cotação recente no início');
	if (end.value === null) reasons.push('Sem cotação recente no fim');
	if (move.invalid) reasons.push('Movimentação incompleta ou não reconhecida');
	if (
		Math.abs(move.delta - (end.quantity - start.quantity)) > 1e-7 ||
		restatementGap(h.asset.id, h.snapshots, h.settled, window.start, window.end)
	)
		reasons.push('Quantidade não conciliada com as movimentações');
	return reasons.join(' · ');
}
function combine(a: number | null, b: number | null) {
	return a === null || b === null ? null : a + b;
}
function nativeFlows(flows: Flow[]) {
	let deposits = 0,
		withdrawals = 0;
	for (const flow of flows) {
		if (flow.native === undefined) return null;
		deposits += Math.max(0, flow.native);
		withdrawals -= Math.min(0, flow.native);
	}
	return { deposits, withdrawals };
}
function nativeGain(
	opening: number | null,
	closing: number | null,
	totals: ReturnType<typeof nativeFlows>
) {
	if (opening === null || closing === null || !totals) return null;
	return closing - opening - totals.deposits + totals.withdrawals;
}
function recordForeign(
	m: WealthMonth,
	h: Holding,
	start: ReturnType<typeof mark>,
	end: ReturnType<typeof mark>,
	flows: Flow[],
	gainBrl: number | null
) {
	const totals = nativeFlows(flows);
	const gain =
		gainBrl === null ? null : nativeGain(start.native, end.native, totals);
	const nativeBrl = gain !== null && end.fx !== null ? gain * end.fx : null;
	(m.foreign ??= []).push({
		assetId: h.asset.id,
		currency: h.asset.currency!,
		opening: start.native,
		closing: end.native,
		deposits: totals?.deposits ?? null,
		withdrawals: totals?.withdrawals ?? null,
		gain,
		gainBrl: nativeBrl,
		fxEffect:
			gainBrl !== null && nativeBrl !== null ? gainBrl - nativeBrl : null,
		estimated: start.estimated || end.estimated
	});
}
function recordEstimates(
	m: WealthMonth,
	h: Holding,
	start: ReturnType<typeof mark>,
	end: ReturnType<typeof mark>
) {
	for (const point of [start, end]) {
		if (point.trade)
			(m.estimates ??= []).push({
				assetId: h.asset.id,
				date: point.trade.date,
				method: point.trade.method
			});
	}
}
function addHolding(
	h: Holding,
	window: PeriodWindow,
	m: WealthMonth,
	flows: Flow[]
) {
	const start = mark(h, window.start),
		end = mark(h, window.end);
	recordEstimates(m, h, start, end);
	const events = h.settled.filter(
		(e) => e.event_date > window.start && e.event_date <= window.end
	);
	if (start.quantity + end.quantity === 0 && !events.length) return;
	m.opening += start.value ?? 0;
	m.closing += end.value ?? 0;
	const part = empty(m.month);
	const move = movements(events, part);
	m.purchases += part.purchases;
	m.withdrawals += part.withdrawals;
	m.dividends += part.dividends;
	m.interest += part.interest;
	m.otherIncome += part.otherIncome;
	flows.push(...move.flows);
	const reason = gapReason(h, window, move, start, end);
	const netFlow = part.purchases - part.withdrawals - income(part);
	// Missing marks are excluded from the quoted total. Reconcile that exact
	// change per asset, retaining null so it is never displayed as a zero price.
	const amount = (end.value ?? 0) - (start.value ?? 0) - netFlow;
	if (h.wise)
		recordForeign(m, h, start, end, move.flows, reason ? null : amount);
	if (reason) {
		m.issues.push({
			assetId: h.asset.id,
			opening: start.value,
			closing: end.value,
			netFlow,
			amount,
			reason
		});
		m.gaps++;
		m.realized = null;
		return;
	}
	if (start.quantity + end.quantity + move.flows.length === 0) return;
	m.measured++;
	m.gain += amount;
	const realized = realizedGain(h, window, start.quantity, part.withdrawals);
	m.realized = combine(m.realized, realized);
}

export function firstMonth(rows: Rows, today: string) {
	let first = today;
	for (const e of rows.events)
		if (e.source !== 'b3_negociacao' && e.event_date < first)
			first = e.event_date;
	for (const s of rows.snapshots)
		if (s.snapshot_date < first) first = s.snapshot_date;
	return first.slice(0, 7);
}

function benchmark(rates: CdiRate[], window: PeriodWindow) {
	const days = rates.filter(
		(r) => r.date > window.start && r.date <= window.end
	);
	if (!days.length) return null;
	let prior = window.start;
	for (const day of days) {
		if (Date.parse(day.date) - Date.parse(prior) > 5 * 86400000) return null;
		prior = day.date;
	}
	return Date.parse(window.end) - Date.parse(prior) > 4 * 86400000
		? null
		: cdiFactor(days, window.start, window.end) - 1;
}

export function wealthHistory(
	rows: Rows,
	today: string,
	rates: CdiRate[],
	owner?: string,
	fxRates: ReadonlyMap<string, FxRate[]> = new Map()
) {
	const events = group(rows.events),
		snapshots = group(rows.snapshots),
		quotes = group(rows.quotes.filter((quote) => quote.quote_date <= today));
	const assets = rows.assets.filter((a) => !owner || a.owner_user_id === owner);
	if (!assets.length) return [];
	const holdings = assets.map((a) =>
		prepare(
			a,
			events.get(a.id) ?? [],
			snapshots.get(a.id) ?? [],
			quotes.get(a.id) ?? [],
			fxRates.get(a.currency ?? 'BRL') ?? []
		)
	);
	if (!holdings.some((h) => h.settled.length || h.snapshots.length)) return [];
	const first = firstMonth(
		{
			...rows,
			events: holdings.flatMap((h) => h.settled),
			snapshots: holdings.flatMap((h) => h.snapshots)
		},
		today
	);
	const serial = (date: string) =>
		Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
	return recentMonths(today, serial(today) - serial(first) + 1)
		.reverse()
		.map((month) => {
			const window = monthWindow(month, today);
			const m = empty(month),
				flows: Flow[] = [];
			for (const h of holdings) addHolding(h, window, m, flows);
			if (!m.gaps && m.measured)
				m.rate = modifiedDietz(m.opening, m.closing, flows, window).returnRate;
			m.cdi = benchmark(rates, window);
			return m;
		});
}
