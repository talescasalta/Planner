<script lang="ts">
	import type { Snippet } from 'svelte';
	import { brl, brlAxis, monthName } from '$lib/format';
	import {
		monthLabel,
		nextMonthIndex,
		visibleMonthLabels
	} from './monthly-trend';
	import { axisScale } from './scale';

	type Series = { id: string; name: string; color: string };
	type Point = { month: string; values: Record<string, number> };

	// One column (or group of columns) per month. The panel under the plot is
	// both the legend and the readout of the selected month, so names, colors
	// and exact values are always in the same place, with or without a mouse.
	let {
		points,
		series,
		mode = 'stacked',
		height = 220,
		initialMonth = '',
		isolatable = false,
		average = false,
		emptyMessage = 'Sem dados suficientes.',
		footer
	}: {
		points: Point[];
		series: Series[];
		mode?: 'stacked' | 'grouped';
		height?: number;
		initialMonth?: string;
		// Clicking a name shows only that series, starting from the axis.
		isolatable?: boolean;
		// Dashed line with the mean; only drawn for a single visible series.
		average?: boolean;
		emptyMessage?: string;
		footer?: Snippet<[Point]>;
	} = $props();

	const GUTTER = 60;
	let width = $state(320);
	let chosen = $state<string | null>(null);
	let isolatedId = $state<string | null>(null);

	let selectedIndex = $derived.by(() => {
		const index = points.findIndex(
			(point) => point.month === (chosen ?? initialMonth)
		);
		return index >= 0 ? index : points.length - 1;
	});
	let selected = $derived(points[selectedIndex]);
	let isolated = $derived(series.find((item) => item.id === isolatedId));
	let visible = $derived(isolated ? [isolated] : series);

	// A month whose refunds exceed the spending has no height to draw; the
	// readout still shows the real, negative number.
	const drawn = (point: Point, id: string) =>
		Math.max(0, point.values[id] ?? 0);
	const totalOf = (point: Point) =>
		series.reduce((sum, item) => sum + (point.values[item.id] ?? 0), 0);
	const stackOf = (point: Point) =>
		visible.reduce((sum, item) => sum + drawn(point, item.id), 0);

	let axis = $derived(
		axisScale(
			mode === 'stacked'
				? points.map(stackOf)
				: points.flatMap((point) =>
						visible.map((item) => drawn(point, item.id))
					),
			3
		)
	);
	let mean = $derived(
		average && visible.length === 1 && points.length > 1
			? points.reduce(
					(sum, point) => sum + (point.values[visible[0].id] ?? 0),
					0
				) / points.length
			: null
	);
	let labels = $derived(
		visibleMonthLabels(
			points.map((point) => point.month),
			Math.max(0, width - GUTTER)
		)
	);
	const share = (value: number) => `${(value / axis.max) * 100}%`;

	function selectWithKey(event: KeyboardEvent, index: number) {
		const next = nextMonthIndex(event.key, index, points.length);
		if (next === null) return;
		event.preventDefault();
		chosen = points[next].month;
		const target = event.currentTarget as HTMLButtonElement;
		(
			target.parentElement?.children[next] as HTMLButtonElement | undefined
		)?.focus();
	}
</script>

{#snippet entry(item: Series, value: number)}
	<span class="flex items-center gap-1.5 text-xs text-text-muted">
		<span
			class="h-2.5 w-2.5 shrink-0 rounded-[3px]"
			style:background-color={item.color}
		></span>
		<span class="truncate">{item.name}</span>
	</span>
	<span class="mt-0.5 block text-sm font-semibold text-text tabular-nums"
		>{brl(value)}</span
	>
{/snippet}

{#if !selected}
	<div
		class="flex h-40 items-center justify-center rounded-md border border-dashed border-border bg-canvas text-sm text-text-muted"
	>
		{emptyMessage}
	</div>
{:else}
	<div class="relative pt-2" bind:clientWidth={width}>
		<div class="relative" style:height="{height}px">
			{#each axis.ticks as tick (tick)}
				<div
					class="pointer-events-none absolute inset-x-0 flex items-center"
					style:bottom={share(tick)}
				>
					<span
						class="absolute left-0 translate-y-px text-[11px] text-text-muted tabular-nums"
						>{brlAxis(tick)}</span
					>
					<span
						class="absolute right-0 border-t border-border"
						style:left="{GUTTER}px"
					></span>
				</div>
			{/each}
			<div
				class="absolute inset-y-0 right-0 flex"
				style:left="{GUTTER}px"
				role="group"
				aria-label="Selecionar mês"
			>
				{#each points as point, index (point.month)}
					<button
						type="button"
						class="relative flex h-full min-w-0 flex-1 items-end justify-center gap-0.5 rounded-t-md px-0.5 focus-visible:outline-2 focus-visible:outline-primary {index ===
						selectedIndex
							? 'bg-gray-500/10'
							: ''}"
						aria-label={monthName(point.month)}
						aria-pressed={index === selectedIndex}
						tabindex={index === selectedIndex ? 0 : -1}
						onpointerenter={() => (chosen = point.month)}
						onclick={() => (chosen = point.month)}
						onkeydown={(event) => selectWithKey(event, index)}
					>
						{#if mode === 'stacked'}
							<span
								class="flex w-3/5 max-w-10 flex-col-reverse gap-0.5 overflow-hidden rounded-t"
								style:height={share(stackOf(point))}
							>
								{#each visible as item (item.id)}
									{#if drawn(point, item.id) > 0}
										<span
											class="w-full"
											style:flex="{drawn(point, item.id)} 0 0"
											style:background-color={item.color}
										></span>
									{/if}
								{/each}
							</span>
						{:else}
							{#each visible as item (item.id)}
								<span
									class="w-1/3 max-w-6 rounded-t"
									style:height={share(drawn(point, item.id))}
									style:background-color={item.color}
								></span>
							{/each}
						{/if}
					</button>
				{/each}
			</div>
			{#if mean !== null && mean > 0}
				<div
					class="pointer-events-none absolute right-0 border-t-[1.5px] border-dashed border-text-muted"
					style:left="{GUTTER}px"
					style:bottom={share(mean)}
				></div>
			{/if}
		</div>
		<div
			class="mt-1.5 flex text-[11px] text-text-muted"
			style:padding-left="{GUTTER}px"
			aria-hidden="true"
		>
			{#each points as point, index (point.month)}
				<span
					class="min-w-0 flex-1 text-center whitespace-nowrap capitalize {index ===
					selectedIndex
						? 'font-semibold text-text'
						: ''}"
					>{labels.has(point.month) ? monthLabel(point.month) : ''}</span
				>
			{/each}
		</div>
	</div>

	<div class="mt-3 rounded-md bg-canvas p-3">
		<p
			class="flex flex-wrap items-baseline justify-between gap-x-3 text-sm font-semibold text-text"
			aria-live="polite"
		>
			<span>{monthName(selected.month)}</span>
			{#if mode === 'stacked' && series.length > 1}
				<span class="tabular-nums">{brl(totalOf(selected))}</span>
			{/if}
		</p>
		<div class="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
			{#each series as item (item.id)}
				{#if isolatable}
					<button
						type="button"
						class="-m-1 min-w-0 rounded p-1 text-left hover:bg-gray-500/10 focus-visible:outline-2 focus-visible:outline-primary {isolated &&
						isolated.id !== item.id
							? 'opacity-50'
							: ''}"
						aria-pressed={isolated?.id === item.id}
						onclick={() =>
							(isolatedId = isolatedId === item.id ? null : item.id)}
						>{@render entry(item, selected.values[item.id] ?? 0)}</button
					>
				{:else}
					<div class="min-w-0">
						{@render entry(item, selected.values[item.id] ?? 0)}
					</div>
				{/if}
			{/each}
			{#if mean !== null}
				<div class="min-w-0">
					<span class="flex items-center gap-1.5 text-xs text-text-muted">
						<span
							class="w-3.5 shrink-0 border-t-[1.5px] border-dashed border-text-muted"
						></span>
						Média do período
					</span>
					<span
						class="mt-0.5 block text-sm font-semibold text-text tabular-nums"
						>{brl(mean)}</span
					>
				</div>
			{/if}
			{@render footer?.(selected)}
		</div>
	</div>
{/if}
