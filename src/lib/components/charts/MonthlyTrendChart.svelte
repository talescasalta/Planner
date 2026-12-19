<script lang="ts">
	import { money } from '$lib/format';
	import { scaleBand } from 'd3-scale';
	import { Axis, Chart, Spline, Svg } from 'layerchart';
	import {
		monthLabel,
		nextMonthIndex,
		visibleMonthLabels
	} from './monthly-trend';

	type Point = {
		month: string;
		expenses: number;
		credits: number;
		balance: number;
	};
	let { data, currency = 'BRL' }: { data: Point[]; currency?: string } =
		$props();
	let width = $state(320);
	let selectedMonth = $state<string | null>(null);
	let selectedIndex = $derived.by(() => {
		const index = data.findIndex((d) => d.month === selectedMonth);
		return index >= 0 ? index : Math.max(0, data.length - 1);
	});
	let selected = $derived(data[selectedIndex]);
	let labels = $derived(
		visibleMonthLabels(
			data.map((d) => d.month),
			Math.max(0, width - (width < 400 ? 64 : 80) - 12)
		)
	);
	let yMax = $derived(
		Math.max(1, ...data.flatMap((d) => [d.expenses, d.credits]))
	);
	let compact = $derived(
		new Intl.NumberFormat('pt-BR', {
			style: 'currency',
			currency,
			notation: 'compact',
			maximumFractionDigits: 1
		})
	);
	let left = $derived(width < 400 ? 64 : 80);

	function selectWithKey(event: KeyboardEvent, index: number) {
		const next = nextMonthIndex(event.key, index, data.length);
		if (next === null) return;
		event.preventDefault();
		selectedMonth = data[next].month;
		const target = event.currentTarget as HTMLButtonElement;
		(
			target.parentElement?.children[next] as HTMLButtonElement | undefined
		)?.focus();
	}
</script>

{#if data.length === 0}
	<div
		class="flex h-56 items-center justify-center rounded-md border border-dashed border-gray-200 bg-gray-50 text-sm text-gray-500"
	>
		Sem dados de evolução.
	</div>
{:else}
	<div class="relative h-64 w-full" bind:clientWidth={width}>
		<Chart
			{data}
			x="month"
			xScale={scaleBand().padding(0.1)}
			y={['expenses', 'credits']}
			yDomain={[0, yMax]}
			yNice
			padding={{ top: 16, right: 12, bottom: 28, left }}
		>
			<Svg>
				<Axis
					placement="left"
					ticks={width < 400 ? 3 : 4}
					format={(v: number) => compact.format(v)}
					grid
					rule={false}
					classes={{ tickLabel: 'text-[11px] fill-gray-500' }}
				/>
				<Axis
					placement="bottom"
					format={(m: string) => (labels.has(m) ? monthLabel(m) : '')}
					tickOcclusion={{ padding: 8, priority: 'end' }}
					rule
					classes={{ tickLabel: 'text-[11px] fill-gray-600 capitalize' }}
				/>
				<Spline y="credits" class="stroke-emerald-500" stroke-width="2" />
				<Spline y="expenses" class="stroke-rose-500" stroke-width="2" />
			</Svg>
		</Chart>
		<!-- Each month has a full-height touch target in the plot area. -->
		<div
			class="absolute flex"
			style:top="16px"
			style:bottom="28px"
			style:left={left + 'px'}
			style:right="12px"
			role="group"
			aria-label="Selecionar mês"
		>
			{#each data as point, index (point.month)}
				<button
					type="button"
					class="relative min-w-0 flex-1 rounded-sm focus-visible:outline-2 focus-visible:outline-blue-500"
					aria-label={monthLabel(point.month, true)}
					aria-pressed={index === selectedIndex}
					tabindex={index === selectedIndex ? 0 : -1}
					onpointerenter={() => (selectedMonth = point.month)}
					onclick={() => (selectedMonth = point.month)}
					onkeydown={(event) => selectWithKey(event, index)}
				>
					{#if index === selectedIndex}
						<span
							class="pointer-events-none absolute inset-y-0 left-1/2 border-l border-dashed border-gray-400"
						></span>
					{/if}
				</button>
			{/each}
		</div>
	</div>
	<div class="mt-3 flex flex-wrap items-center gap-4 text-xs text-gray-600">
		<span class="inline-flex items-center gap-1.5"
			><span class="h-2 w-3 rounded-sm bg-rose-500"></span>Despesas</span
		>
		<span class="inline-flex items-center gap-1.5"
			><span class="h-2 w-3 rounded-sm bg-emerald-500"></span>Receitas</span
		>
	</div>
	{#if selected}
		<span class="sr-only" aria-live="polite"
			>{monthLabel(selected.month, true)}</span
		>
		<div
			class="mt-3 grid gap-2 rounded-md border border-gray-200 p-3 text-sm [&_strong]:break-words {width >=
			560
				? 'grid-cols-4'
				: 'grid-cols-2'}"
		>
			<strong class="capitalize">{monthLabel(selected.month, true)}</strong>
			<span
				>Receitas <strong data-private class="block text-emerald-600"
					>{money(selected.credits, currency)}</strong
				></span
			>
			<span
				>Despesas <strong data-private class="block text-rose-600"
					>{money(selected.expenses, currency)}</strong
				></span
			>
			<span
				>Saldo <strong data-private class="block"
					>{money(selected.balance, currency)}</strong
				></span
			>
		</div>
	{/if}
{/if}
