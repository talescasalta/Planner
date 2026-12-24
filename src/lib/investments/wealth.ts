export interface WealthGap {
	assetId: string;
	opening: number | null;
	closing: number | null;
	netFlow: number;
	amount: number;
	reason: string;
}

export interface ForeignWealth {
	assetId: string;
	currency: string;
	opening: number | null;
	closing: number | null;
	deposits: number | null;
	withdrawals: number | null;
	gain: number | null;
	gainBrl: number | null;
	fxEffect: number | null;
	estimated: boolean;
}

export interface WealthMonth {
	estimates?: { assetId: string; date: string; method: string }[];
	foreign?: ForeignWealth[];
	issues: WealthGap[];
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
	const opening = months[0]?.opening ?? 0;
	return months.map((m) => {
		contributions += m.purchases - m.withdrawals;
		gains += m.gain;
		payouts += income(m);
		const change = m.closing - opening;
		for (const issue of m.issues) adjustments += issue.amount;
		return {
			...m,
			change,
			contributions,
			gains,
			payouts,
			adjustments,
			base: m.closing - gains
		};
	});
}

// A balance of zero caused by a missing price is unknown, not zero.
export function missingBalances(points: WealthMonth[]) {
	const first = points[0];
	const last = points[points.length - 1];
	return {
		opening: !first.opening && first.issues.some((g) => g.opening === null),
		closing: !last.closing && last.issues.some((g) => g.closing === null)
	};
}
