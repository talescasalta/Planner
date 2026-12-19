export interface WealthMonth {
	month: string;
	opening: number;
	closing: number;
	purchases: number;
	withdrawals: number;
	dividends: number;
	interest: number;
	otherIncome: number;
	realized: number | null;
	gain: number;
	gaps: number;
	measured: number;
	rate: number | null;
	cdi: number | null;
}

export function income(m: WealthMonth) {
	return m.dividends + m.interest + m.otherIncome;
}

export function evolution(history: WealthMonth[], limit: number) {
	const months = history.slice(-limit);
	let contributions = 0,
		gains = 0,
		payouts = 0,
		adjustments = 0;
	let previous = months[0]?.opening ?? 0;
	return months.map((m) => {
		contributions += m.purchases - m.withdrawals;
		gains += m.gain;
		payouts += income(m);
		// An asset entering or leaving coverage is never a deposit or profit.
		adjustments +=
			m.closing - previous - (m.purchases - m.withdrawals) + income(m) - m.gain;
		previous = m.closing;
		return {
			...m,
			contributions,
			gains,
			payouts,
			adjustments,
			base: m.closing - gains
		};
	});
}
