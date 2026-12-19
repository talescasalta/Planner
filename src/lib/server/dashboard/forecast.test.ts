import { describe, expect, it } from 'vitest';
import { buildInstallmentForecast, buildProjection } from './forecast';
import { selectDashboardRows, type TransactionRow } from './rows';

function expense(overrides: Partial<TransactionRow> = {}): TransactionRow {
	return {
		flow: 'expense',
		date: '2026-12-02',
		amount: -100,
		...overrides
	} as TransactionRow;
}

describe('dashboard forecasts', () => {
	it('projects only unpaid installments across the year boundary', () => {
		const plan = { installment_group_key: 'group', installment_total: 4 };
		const rows = [
			expense({ ...plan, installment_number: 2 }),
			expense({ ...plan, installment_number: 1, date: '2026-11-02' }),
			expense({ ...plan, installment_number: 3, flow: 'refund' })
		];
		expect(buildInstallmentForecast(rows, '2026-12')).toEqual({
			months: [
				{ month: '2027-01', total: 100, count: 1 },
				{ month: '2027-02', total: 100, count: 1 }
			],
			totalCommitted: 200
		});
	});

	it('nets refunds and excludes last month purchases from the daily pace', () => {
		const rows = [
			expense(),
			expense({ flow: 'refund', amount: 20 }),
			expense({ date: '2026-11-30', reference_month: '2026-12' })
		];
		expect(
			buildProjection(rows, '2026-12', [], new Date(2026, 11, 2))
		).toBeNull();
		expect(
			buildProjection(rows, '2026-12', [], new Date(2026, 11, 10))
		).toMatchObject({
			spent: 80,
			projected: 248,
			baseline: null
		});
	});

	it('keeps the same profile filter when comparing months', () => {
		const current = expense({ owner_profile_id: 'one' });
		const prior = expense({
			owner_profile_id: 'one',
			reference_month: '2026-11'
		});
		const view = selectDashboardRows(
			[
				current,
				prior,
				expense({ owner_profile_id: 'two', reference_month: '2026-11' })
			],
			new URL('https://example.test/?profile=one')
		);
		expect(view.filtered).toEqual([current]);
		expect(view.previousRows).toEqual([prior]);
	});
});
