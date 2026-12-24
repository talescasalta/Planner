<script module lang="ts">
	export type CategorySelection = {
		categoryId: string;
		subcategoryId: string;
		categoryName: string;
		subcategoryName: string;
	};
</script>

<script lang="ts">
	import { brl, pct } from '$lib/format';
	import { ChevronDown } from 'lucide-svelte';

	type Leaf = { id: string; name: string; total: number };
	type Group = Leaf & { children: Leaf[] };

	// Ranked bars, largest first: tap a group to open what is inside it, tap an
	// item to select it. One color for all of them, because the length already
	// carries the value; `colors` is for groups that own a color elsewhere.
	let {
		nodes,
		selected = null,
		onSelect,
		expandedId = $bindable(null),
		colors = {},
		baselines = {},
		limit = 8,
		emptyMessage = 'Sem despesas para os filtros atuais.'
	}: {
		nodes: Group[];
		selected?: CategorySelection | null;
		onSelect?: (selection: CategorySelection | null) => void;
		expandedId?: string | null;
		colors?: Record<string, string>;
		// Usual value per group id, drawn as a mark over the bar.
		baselines?: Record<string, number>;
		limit?: number;
		emptyMessage?: string;
	} = $props();

	let showAll = $state(false);
	let total = $derived(nodes.reduce((sum, node) => sum + node.total, 0));
	let max = $derived(
		Math.max(1, ...nodes.flatMap((node) => [node.total, usual(node.id)]))
	);
	let shown = $derived(showAll ? nodes : nodes.slice(0, limit));

	function usual(id: string) {
		return baselines[id] ?? 0;
	}

	const colorOf = (id: string) => colors[id] ?? 'var(--color-primary)';
	const isSelected = (group: Group, leaf: Leaf) =>
		selected?.categoryId === group.id && selected?.subcategoryId === leaf.id;

	function pick(group: Group, leaf: Leaf) {
		onSelect?.(
			isSelected(group, leaf)
				? null
				: {
						categoryId: group.id,
						subcategoryId: leaf.id,
						categoryName: group.name,
						subcategoryName: leaf.name
					}
		);
	}

	function openGroup(group: Group) {
		if (group.children.length === 0) {
			pick(group, { ...group, id: `${group.id}-self` });
			return;
		}
		expandedId = expandedId === group.id ? null : group.id;
	}
</script>

{#snippet row(item: Leaf, limitValue: number, color: string, mark: number)}
	<span class="flex items-baseline justify-between gap-3 text-sm">
		<span class="truncate text-text">{item.name}</span>
		<span class="flex shrink-0 items-baseline gap-2 tabular-nums">
			<span class="font-medium text-text">{brl(item.total)}</span>
			<span class="w-9 text-right text-xs text-text-muted"
				>{pct(total > 0 ? item.total / total : 0, 0)}</span
			>
		</span>
	</span>
	<span class="relative mt-1.5 block h-2 rounded bg-gray-500/10">
		<span
			class="block h-2 rounded"
			style:width="{(item.total / limitValue) * 100}%"
			style:background-color={color}
		></span>
		{#if mark > 0}
			<span
				class="absolute -inset-y-1 w-0.5 rounded bg-text ring-2 ring-surface"
				style:left="calc({(mark / limitValue) * 100}% - 1px)"
				title="Média: {brl(mark)}"
			></span>
		{/if}
	</span>
{/snippet}

{#if nodes.length === 0}
	<div
		class="flex h-40 items-center justify-center rounded-md border border-dashed border-border bg-canvas text-sm text-text-muted"
	>
		{emptyMessage}
	</div>
{:else}
	<ul class="space-y-1">
		{#each shown as group (group.id)}
			{const expandable = $derived(group.children.length > 0)}
			{const open = $derived(expandable && expandedId === group.id)}
			<li>
				<button
					type="button"
					class="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-gray-500/10 focus-visible:outline-2 focus-visible:outline-primary {selected?.categoryId ===
					group.id
						? 'bg-gray-500/10'
						: ''}"
					aria-expanded={expandable ? open : undefined}
					onclick={() => openGroup(group)}
				>
					<ChevronDown
						class="h-4 w-4 shrink-0 text-text-muted transition-transform {open
							? ''
							: '-rotate-90'} {expandable ? '' : 'invisible'}"
					/>
					<span class="min-w-0 flex-1">
						{@render row(group, max, colorOf(group.id), usual(group.id))}
					</span>
				</button>
				{#if open}
					<ul class="mb-2 ml-4 border-l border-border pl-3">
						{#each group.children as leaf (leaf.id)}
							<li>
								<button
									type="button"
									class="block min-h-11 w-full rounded-md px-2 py-2 text-left hover:bg-gray-500/10 focus-visible:outline-2 focus-visible:outline-primary {isSelected(
										group,
										leaf
									)
										? 'bg-primary-soft'
										: ''}"
									aria-pressed={isSelected(group, leaf)}
									onclick={() => pick(group, leaf)}
								>
									{@render row(leaf, group.total, colorOf(group.id), 0)}
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</li>
		{/each}
	</ul>
	{#if nodes.length > limit}
		<button
			type="button"
			class="mt-2 min-h-11 px-2 text-sm font-medium text-primary hover:underline"
			onclick={() => (showAll = !showAll)}
			>{showAll ? 'Mostrar menos' : `Mostrar todas (${nodes.length})`}</button
		>
	{/if}
{/if}
