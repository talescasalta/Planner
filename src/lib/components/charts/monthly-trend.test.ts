import { describe, expect, it } from 'vitest';
import {
	monthLabel,
	nextMonthIndex,
	visibleMonthLabels
} from './monthly-trend';

describe('monthly trend controls', () => {
	const months = Array.from(
		{ length: 12 },
		(_, i) => '2026-' + String(i + 1).padStart(2, '0')
	);

	it('keeps the final label on narrow screens and shows all when space permits', () => {
		expect([...visibleMonthLabels(months, 30)]).toEqual(['2026-12']);
		expect(visibleMonthLabels(months, 250).size).toBeLessThanOrEqual(5);
		expect(visibleMonthLabels(months, 250).has('2026-12')).toBe(true);
		expect([...visibleMonthLabels(months, 800)]).toEqual(months);
		expect([...visibleMonthLabels([], 30)]).toEqual([]);
	});

	it('moves keyboard selection without leaving the available months', () => {
		expect(nextMonthIndex('ArrowLeft', 0, 12)).toBe(0);
		expect(nextMonthIndex('ArrowRight', 11, 12)).toBe(11);
		expect(nextMonthIndex('ArrowRight', 2, 12)).toBe(3);
		expect(nextMonthIndex('Home', 5, 12)).toBe(0);
		expect(nextMonthIndex('End', 5, 12)).toBe(11);
		expect(nextMonthIndex('Tab', 5, 12)).toBeNull();
		expect(nextMonthIndex('ArrowRight', 0, 0)).toBeNull();
	});

	it('formats a full month with its year and preserves invalid input', () => {
		expect(monthLabel('2026-09', true)).toContain('setembro');
		expect(monthLabel('2026-09', true)).toContain('2026');
		expect(monthLabel('2026-13')).toBe('2026-13');
	});
});
