import type { WealthMonth } from '$lib/investments/wealth';

let balance = 10000;
export const wealthFixture: WealthMonth[] = Array.from(
	{ length: 30 },
	(_, i) => {
		const opening = balance;
		const purchases = i % 4 === 0 ? 2000 : 450;
		const withdrawals = i % 6 === 0 ? 800 : 0;
		const gain = [-550, 110, 890, 235, -175, 300][i % 6];
		const adjustment = i === 27 ? 4100 : 0;
		balance += purchases - withdrawals + gain - 30 + adjustment;
		return {
			month: new Date(Date.UTC(2024, i, 1)).toISOString().slice(0, 7),
			opening,
			closing: balance,
			purchases,
			withdrawals,
			gain,
			dividends: 30,
			interest: 0,
			otherIncome: 0,
			realized: withdrawals ? 80 : 0,
			rate: adjustment ? null : gain / opening,
			cdi: 0.01,
			gaps: adjustment ? 1 : 0,
			issues: adjustment
				? [
						{
							assetId: 'TEST11',
							opening: null,
							closing: adjustment,
							netFlow: 0,
							amount: adjustment,
							reason: 'Sem cotação recente no início'
						}
					]
				: [],
			measured: 1
		};
	}
);
