<script lang="ts">
	import { gainClass } from '$lib/format';

	type Row = {
		id: string;
		label: string;
		value: number;
		text: string;
		// Dot beside the name (an asset's class, for example).
		dot?: string;
	};

	// Signed values from a shared zero. The zero line moves with the data, so a
	// list with only gains uses the whole width instead of half of it.
	let { rows, emptyMessage }: { rows: Row[]; emptyMessage: string } = $props();

	let low = $derived(Math.min(0, ...rows.map((row) => row.value)));
	let high = $derived(Math.max(0, ...rows.map((row) => row.value)));
	let span = $derived(high - low || 1);
	let zero = $derived((-low / span) * 100);
	const size = (value: number) => (Math.abs(value) / span) * 100;
</script>

{#if rows.length === 0}
	<p class="text-xs text-text-muted">{emptyMessage}</p>
{:else}
	<ul class="space-y-2">
		{#each rows as row (row.id)}
			<li class="flex items-center gap-3 text-xs">
				<span
					class="flex w-28 shrink-0 items-center gap-1.5 text-text sm:w-36"
					title={row.label}
				>
					{#if row.dot}
						<span
							class="h-2 w-2 shrink-0 rounded-full"
							style:background-color={row.dot}
						></span>
					{/if}
					<span class="truncate">{row.label}</span>
				</span>
				<span class="relative h-4 flex-1" aria-hidden="true">
					<span
						class="absolute top-0.5 h-3 {row.value < 0
							? 'rounded-l bg-expense'
							: 'rounded-r bg-income'}"
						style:left="{row.value < 0 ? zero - size(row.value) : zero}%"
						style:width="{size(row.value)}%"
					></span>
					<span
						class="absolute -inset-y-1 w-px bg-gray-400"
						style:left="{zero}%"
					></span>
				</span>
				<span
					class="w-24 shrink-0 text-right font-medium tabular-nums {gainClass(
						row.value
					)}">{row.text}</span
				>
			</li>
		{/each}
	</ul>
{/if}
