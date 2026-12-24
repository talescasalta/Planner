import { scaleLinear } from 'd3-scale';

export interface AxisScale {
	min: number;
	max: number;
	ticks: number[];
}

// Rounds the axis to clean numbers and always keeps zero on it, so the size of
// a mark can be trusted.
export function axisScale(values: number[], count = 4): AxisScale {
	const low = Math.min(0, ...values);
	const high = Math.max(0, ...values);
	const scale = scaleLinear()
		.domain([low, high === low ? low + 1 : high])
		.nice(count);
	const [min, max] = scale.domain();
	return { min, max, ticks: scale.ticks(count) };
}

export interface BandPiece {
	// Each corner is [position on the x axis, value].
	corners: [number, number][];
	positive: boolean;
}

// The area between two lines, cut where they cross so each piece is entirely a
// gain (upper above lower) or entirely a loss.
export function bandPieces(
	x: number[],
	lower: number[],
	upper: number[]
): BandPiece[] {
	const pieces: BandPiece[] = [];
	for (let i = 1; i < x.length; i++) {
		const before = upper[i - 1] - lower[i - 1];
		const after = upper[i] - lower[i];
		const start: [number, number][] = [
			[x[i - 1], lower[i - 1]],
			[x[i - 1], upper[i - 1]]
		];
		const end: [number, number][] = [
			[x[i], upper[i]],
			[x[i], lower[i]]
		];
		if (before * after < 0) {
			const t = before / (before - after);
			const cross: [number, number] = [
				x[i - 1] + (x[i] - x[i - 1]) * t,
				lower[i - 1] + (lower[i] - lower[i - 1]) * t
			];
			pieces.push({ corners: [...start, cross], positive: before > 0 });
			pieces.push({ corners: [cross, ...end], positive: after > 0 });
		} else {
			pieces.push({
				corners: [...start, ...end],
				positive: before + after >= 0
			});
		}
	}
	return pieces;
}

// Index of the point closest to a position on the x axis.
export function nearestIndex(positions: number[], target: number): number {
	let best = 0;
	positions.forEach((position, index) => {
		if (Math.abs(position - target) < Math.abs(positions[best] - target))
			best = index;
	});
	return best;
}
