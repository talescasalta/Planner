<script lang="ts">
	import { cdiClass, percentOfCdi, signedPct } from '$lib/format';

	// Portfolio and CDI as two bars from the same zero: the longer one won.
	let {
		portfolio,
		cdi,
		ofCdi
	}: { portfolio: number | null; cdi: number; ofCdi: number | null } = $props();

	let low = $derived(Math.min(0, portfolio ?? 0, cdi));
	let span = $derived(Math.max(0, portfolio ?? 0, cdi) - low || 1);
	let rows = $derived([
		{
			name: 'Carteira',
			rate: portfolio,
			color:
				(portfolio ?? 0) < 0 ? 'var(--color-expense)' : 'var(--color-primary)'
		},
		{ name: 'CDI', rate: cdi, color: 'var(--color-gray-400)' }
	]);
	let gap = $derived(portfolio === null ? null : (portfolio - cdi) * 100);
	let verdict = $derived.by(() => {
		if (gap === null) return 'Sem preço suficiente para comparar.';
		if (Math.abs(gap) < 0.005) return 'Empatou com o CDI';
		const points = Math.abs(gap).toLocaleString('pt-BR', {
			minimumFractionDigits: 2,
			maximumFractionDigits: 2
		});
		return `${points} p.p. ${gap > 0 ? 'acima' : 'abaixo'} do CDI`;
	});
</script>

<p class="text-lg font-semibold text-text">{verdict}</p>
<!-- A share of the CDI only means something for a positive return. -->
{#if ofCdi !== null && ofCdi >= 0}
	<p class="text-sm font-medium {cdiClass(ofCdi)}">
		Equivale a {percentOfCdi(ofCdi)}
	</p>
{/if}
<dl class="mt-4 space-y-3">
	{#each rows as row (row.name)}
		<div>
			<div class="flex justify-between text-sm">
				<dt class="text-text-muted">{row.name}</dt>
				<dd class="font-semibold text-text tabular-nums">
					{signedPct(row.rate)}
				</dd>
			</div>
			<div class="relative mt-1 h-3" aria-hidden="true">
				<span
					class="absolute inset-y-0 {(row.rate ?? 0) < 0
						? 'rounded-l'
						: 'rounded-r'}"
					style:left="{((Math.min(0, row.rate ?? 0) - low) / span) * 100}%"
					style:width="{(Math.abs(row.rate ?? 0) / span) * 100}%"
					style:background-color={row.color}
				></span>
				<span
					class="absolute -inset-y-1 w-px bg-gray-400"
					style:left="{(-low / span) * 100}%"
				></span>
			</div>
		</div>
	{/each}
</dl>
