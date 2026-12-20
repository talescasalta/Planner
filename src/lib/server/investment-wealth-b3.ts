import { normalizeType, type EventRow } from './investment-positions';

function typeOf(e: EventRow) {
	return normalizeType(e.event_type);
}

function sameMonth(a: EventRow | undefined, b: EventRow) {
	return a?.event_date.slice(0, 7) === b.event_date.slice(0, 7);
}

// Only cancel complete, cashless cycles on one asset. An unmatched transfer
// still needs reconciliation, even when the position file shows zero.
export function withoutExpiredRights(events: EventRow[]) {
	const pending: EventRow[] = [];
	const paired = new Set<EventRow>();
	for (const e of events) {
		if (!sameMonth(pending[0], e)) pending.length = 0;
		if (
			e.source !== 'b3_movimentacao' ||
			e.total_value ||
			!(Number(e.quantity) > 0)
		)
			continue;
		if (typeOf(e) === 'transferencia' && e.direction === 'credit')
			pending.push(e);
		if (
			typeOf(e) !== 'direitos de subscricao - nao exercido' ||
			e.direction !== 'debit'
		)
			continue;
		if (
			pending.reduce((sum, row) => sum + Number(row.quantity), 0) === e.quantity
		)
			for (const row of pending) paired.add(row);
		pending.length = 0;
	}
	return events.filter((e) => !paired.has(e));
}

function usableTrade(e: EventRow) {
	return (
		e.source === 'b3_movimentacao' &&
		Number(e.quantity) > 0 &&
		Number(e.unit_price) > 0 &&
		Number(e.total_value) > 0 &&
		Math.abs(
			Number(e.quantity) * Number(e.unit_price) - Number(e.total_value)
		) <= 0.01
	);
}

// Use only information known at this boundary. Never store an execution
// price as a market close or change cost basis and tax calculations.
export function executionMark(events: EventRow[], key: string, date: string) {
	const e = events.findLast((row) => row.event_date <= date);
	if (!e || !usableTrade(e)) return;
	if (key.startsWith('CDB:')) {
		if (
			e.event_date !== date ||
			e.direction !== 'debit' ||
			!['resgate antecipado', 'resgate'].includes(typeOf(e))
		)
			return;
		return {
			price: Number(e.unit_price),
			date: e.event_date,
			method: 'resgate'
		};
	}
	if (
		!/^[A-Z0-9]{4}\d{1,2}$/.test(key) ||
		e.direction !== 'credit' ||
		typeOf(e) !== 'transferencia - liquidacao' ||
		Date.parse(date) - Date.parse(e.event_date) > 12 * 86400000
	)
		return;
	return {
		price: Number(e.unit_price),
		date: e.event_date,
		method: 'liquidação'
	};
}
