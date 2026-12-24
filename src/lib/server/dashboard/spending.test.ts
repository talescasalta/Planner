import { describe, expect, it } from 'vitest';
import {
	buildAboveNormal,
	buildCategoryBaselines,
	buildCategoryMonthTotals
} from './spending';

type MonthTotals = ReturnType<typeof buildCategoryMonthTotals>;

function totals(months: Record<string, Record<string, number>>): MonthTotals {
	return new Map(
		Object.entries(months).map(([month, categories]) => [
			month,
			new Map(
				Object.entries(categories).map(([id, total]) => [
					id,
					{ id, name: id, total }
				])
			)
		])
	);
}

describe('category baselines', () => {
	const byMonth = totals({
		'2026-06': { mercado: 100, lazer: 80 },
		'2026-07': { mercado: 200 },
		'2026-08': { mercado: 400 },
		'2026-09': { mercado: 9999 }
	});

	it('averages only the months before the selected one', () => {
		expect(buildCategoryBaselines(byMonth, '2026-08')).toEqual({
			mercado: 150,
			lazer: 40
		});
	});

	it('is empty until two previous months exist', () => {
		expect(buildCategoryBaselines(byMonth, '2026-07')).toEqual({});
		expect(buildCategoryBaselines(byMonth, '')).toEqual({});
	});

	it('agrees with the out-of-the-ordinary list', () => {
		const [first, second] = buildAboveNormal(byMonth, '2026-08');
		expect(first).toMatchObject({ id: 'mercado', baseline: 150, delta: 250 });
		expect(second).toMatchObject({ id: 'lazer', current: 0, delta: -40 });
	});
});
