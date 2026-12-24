import { describe, expect, it } from 'vitest';
import { axisScale, bandPieces, nearestIndex } from './scale';

describe('axisScale', () => {
	it('rounds the axis to clean numbers and starts at zero', () => {
		const axis = axisScale([4210, 6180]);
		expect(axis.min).toBe(0);
		expect(axis.max).toBeGreaterThanOrEqual(6180);
		expect(axis.ticks.every((tick) => tick % 1000 === 0)).toBe(true);
	});

	it('keeps zero on the axis when values are negative', () => {
		const axis = axisScale([-3, -1]);
		expect(axis.min).toBeLessThanOrEqual(-3);
		expect(axis.max).toBe(0);
		expect(axis.ticks).toContain(0);
	});

	it('survives empty and all-zero data', () => {
		expect(axisScale([]).max).toBeGreaterThan(0);
		expect(axisScale([0, 0]).max).toBeGreaterThan(0);
	});
});

describe('bandPieces', () => {
	it('draws one piece per interval while the lines do not cross', () => {
		const pieces = bandPieces([0, 1, 2], [10, 10, 10], [12, 13, 14]);
		expect(pieces).toHaveLength(2);
		expect(pieces.every((piece) => piece.positive)).toBe(true);
	});

	it('cuts the piece where a gain turns into a loss', () => {
		const pieces = bandPieces([0, 1], [10, 10], [12, 8]);
		expect(pieces.map((piece) => piece.positive)).toEqual([true, false]);
		expect(pieces[0].corners.at(-1)).toEqual([0.5, 10]);
	});
});

it('nearestIndex picks the closest point', () => {
	expect(nearestIndex([0, 10, 50], 28)).toBe(1);
	expect(nearestIndex([0, 10, 50], 31)).toBe(2);
});
