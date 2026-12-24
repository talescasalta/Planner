<script lang="ts">
	import type { Snippet } from 'svelte';
	import { nextMonthIndex } from './monthly-trend';
	import { axisScale, bandPieces, nearestIndex } from './scale';

	type Series = { id: string; name: string; color: string };
	// `x` places the point on the time axis, so gaps between dates stay visible.
	type Point = {
		x: number;
		label: string;
		title: string;
		values: Record<string, number>;
	};

	let {
		points,
		series,
		format,
		formatTick,
		label,
		band,
		height = 240,
		emptyMessage = 'Sem dados suficientes.',
		footer
	}: {
		points: Point[];
		series: Series[];
		format: (value: number) => string;
		formatTick: (value: number) => string;
		label: string;
		// Fills the area between two series: green when `upper` is ahead.
		band?: { lower: string; upper: string };
		height?: number;
		emptyMessage?: string;
		footer?: Snippet<[Point]>;
	} = $props();

	const LEFT = 60;
	const RIGHT = 10;
	const TOP = 10;
	const BOTTOM = 24;

	let width = $state(640);
	let chosen = $state<number | null>(null);
	let index = $derived(Math.min(chosen ?? Infinity, points.length - 1));
	let selected = $derived(points[index]);

	let axis = $derived(
		axisScale(
			points.flatMap((point) => series.map((item) => point.values[item.id])),
			4
		)
	);
	let plotWidth = $derived(Math.max(1, width - LEFT - RIGHT));
	let plotHeight = $derived(height - TOP - BOTTOM);
	let positions = $derived.by(() => {
		const first = points[0]?.x ?? 0;
		const span = (points.at(-1)?.x ?? 0) - first || 1;
		return points.map((point) => LEFT + ((point.x - first) / span) * plotWidth);
	});
	const y = (value: number) =>
		TOP + plotHeight * (1 - (value - axis.min) / (axis.max - axis.min));
	const path = (id: string) =>
		points
			.map((point, i) => `${positions[i]},${y(point.values[id])}`)
			.join(' ');
	let pieces = $derived(
		band
			? bandPieces(
					positions,
					points.map((point) => point.values[band.lower]),
					points.map((point) => point.values[band.upper])
				)
			: []
	);

	// Labels are placed from the newest point backwards, so the last one always
	// shows and none overlaps.
	let labelled = $derived.by(() => {
		const kept: number[] = [];
		let limit = Infinity;
		for (let i = points.length - 1; i >= 0; i--) {
			if (positions[i] > limit) continue;
			kept.push(i);
			limit = positions[i] - 64;
		}
		return kept;
	});

	function select(event: PointerEvent) {
		const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
		chosen = nearestIndex(positions, event.clientX - box.left);
	}

	function selectWithKey(event: KeyboardEvent) {
		const next = nextMonthIndex(event.key, index, points.length);
		if (next === null) return;
		event.preventDefault();
		chosen = next;
	}

	const describe = (point: Point) =>
		`${point.title}: ${series
			.map((item) => `${item.name} ${format(point.values[item.id])}`)
			.join(', ')}`;
</script>

{#if points.length < 2}
	<div
		class="flex h-40 items-center justify-center rounded-md border border-dashed border-border bg-canvas px-4 text-center text-sm text-text-muted"
	>
		{emptyMessage}
	</div>
{:else}
	<div
		bind:clientWidth={width}
		class="touch-pan-y rounded focus-visible:outline-2 focus-visible:outline-primary"
		role="slider"
		tabindex="0"
		aria-label={label}
		aria-valuemin={0}
		aria-valuemax={points.length - 1}
		aria-valuenow={index}
		aria-valuetext={describe(selected)}
		onpointermove={select}
		onpointerdown={select}
		onkeydown={selectWithKey}
	>
		<svg width="100%" {height} aria-hidden="true" class="block">
			{#each axis.ticks as tick (tick)}
				<line
					x1={LEFT}
					x2={width - RIGHT}
					y1={y(tick)}
					y2={y(tick)}
					class={tick === 0 ? 'stroke-gray-400' : 'stroke-border'}
				/>
				<text
					x={LEFT - 8}
					y={y(tick) + 4}
					text-anchor="end"
					class="fill-text-muted text-[11px] tabular-nums"
					>{formatTick(tick)}</text
				>
			{/each}
			{#each pieces as piece, i (i)}
				<polygon
					points={piece.corners
						.map(([px, value]) => `${px},${y(value)}`)
						.join(' ')}
					fill={piece.positive ? 'var(--color-income)' : 'var(--color-expense)'}
					opacity="0.25"
				/>
			{/each}
			<line
				x1={positions[index]}
				x2={positions[index]}
				y1={TOP}
				y2={TOP + plotHeight}
				class="stroke-text-muted"
			/>
			{#each series as item (item.id)}
				<polyline
					points={path(item.id)}
					fill="none"
					stroke={item.color}
					stroke-width="2"
					stroke-linejoin="round"
					stroke-linecap="round"
				/>
				<circle
					cx={positions[index]}
					cy={y(selected.values[item.id])}
					r="5"
					fill={item.color}
					stroke="var(--color-surface)"
					stroke-width="2"
				/>
			{/each}
			{#each labelled as i (i)}
				<text
					x={positions[i]}
					y={height - 6}
					text-anchor={i === points.length - 1
						? 'end'
						: i === 0
							? 'start'
							: 'middle'}
					class="fill-text-muted text-[11px]">{points[i].label}</text
				>
			{/each}
		</svg>
	</div>

	<div class="mt-2 rounded-md bg-canvas p-3">
		<p class="text-sm font-semibold text-text">{selected.title}</p>
		<div class="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
			{#each series as item (item.id)}
				<div class="min-w-0">
					<span class="flex items-center gap-1.5 text-xs text-text-muted">
						<span
							class="h-0.5 w-3.5 shrink-0 rounded"
							style:background-color={item.color}
						></span>
						{item.name}
					</span>
					<span
						class="mt-0.5 block text-sm font-semibold text-text tabular-nums"
						>{format(selected.values[item.id])}</span
					>
				</div>
			{/each}
			{@render footer?.(selected)}
		</div>
	</div>
{/if}
