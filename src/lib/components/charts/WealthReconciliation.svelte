<script lang="ts">
	import { brl, signedBrl, monthShort } from '$lib/format';
	import type { evolution } from '$lib/investments/wealth';
	let {
		points,
		labels
	}: {
		points: ReturnType<typeof evolution>;
		labels: Record<string, { label: string }>;
	} = $props();
	let last = $derived(points[points.length - 1]);
	let estimates = $derived([
		...new Map(
			points
				.flatMap((p) => p.estimates ?? [])
				.map((e) => [e.assetId + e.date, e])
		).values()
	]);
	let issues = $derived(
		points
			.flatMap((p) => p.issues.map((issue) => ({ ...issue, month: p.month })))
			.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))
	);
	let partial = $derived(issues.length > 0);
	let measured = $derived(points.some((p) => p.measured));
	let openingMissing = $derived(
		!points[0].opening && points[0].issues.some((g) => g.opening === null)
	);
	let closingMissing = $derived(
		!last.closing && last.issues.some((g) => g.closing === null)
	);
</script>

{#snippet item(label: string, n: number | null, signed = true)}
	<div class="flex items-baseline justify-between gap-2">
		<dt>{label}</dt>
		<dd class="shrink-0 font-medium tabular-nums" data-private>
			{n === null ? '—' : signed ? signedBrl(n) : brl(n)}
		</dd>
	</div>
{/snippet}

<dl class="mt-3 space-y-2 text-sm">
	{@render item(
		'Saldo inicial cotado',
		openingMissing ? null : points[0].opening,
		false
	)}
	{@render item('Aportes líquidos', last.contributions)}
	{@render item(
		partial ? 'Rendimento parcial' : 'Rendimento',
		measured ? last.gains : null
	)}
	{@render item('Proventos pagos', -last.payouts)}
	{#if partial}
		<div
			class="rounded-md border border-amber-500/60 bg-amber-50 p-3 text-text"
		>
			{@render item('Sem classificação', last.adjustments)}
			<dd class="mt-1 text-xs leading-relaxed">
				O saldo inclui mudanças que não foi possível atribuir a aportes ou
				rendimento. Os valores cotados podem cobrir ativos diferentes no início
				e no fim.
			</dd>
			<dd>
				<details class="mt-2 text-xs">
					<summary class="cursor-pointer py-1 font-semibold"
						>Conferir por mês e ativo ({issues.length})</summary
					>
					<ol class="mt-2 max-h-80 divide-y divide-border overflow-y-auto">
						{#each issues as issue (issue.month + issue.assetId)}
							<li class="space-y-1 py-2">
								<div class="flex justify-between gap-2 font-semibold">
									<span class="min-w-0 break-words"
										>{monthShort(issue.month)} · {labels[issue.assetId]
											?.label ?? 'Ativo'}</span
									>
									<span data-private class="shrink-0 tabular-nums"
										>{signedBrl(issue.amount)}</span
									>
								</div>
								<p>{issue.reason}</p>
								<p data-private>
									Início {issue.opening === null
										? 'sem preço'
										: brl(issue.opening)} · Fim {issue.closing === null
										? 'sem preço'
										: brl(issue.closing)} · Fluxo após proventos {signedBrl(
										issue.netFlow
									)}
								</p>
							</li>
						{/each}
					</ol>
					<p class="mt-2">
						Confira os extratos e posições desses meses. Uma cotação com mais de
						12 dias fica fora do saldo cotado. Uma posição que volta a ter preço
						pode elevar o saldo sem que tenha havido lucro.
					</p>
				</details>
			</dd>
		</div>
	{/if}
	<div class="border-t border-border pt-2">
		{@render item(
			'Saldo final cotado',
			closingMissing ? null : last.closing,
			false
		)}
	</div>
	<div class="font-semibold">
		{@render item(
			'Variação do saldo cotado',
			openingMissing || closingMissing ? null : last.change
		)}
	</div>
</dl>
{#if estimates.length}
	<div class="mt-3 text-xs leading-relaxed text-text-muted">
		<p>
			Sem cotação recente, o saldo foi estimado pelo preço da operação. Isso
			pode alterar o rendimento de cada mês.
		</p>
		{#each estimates as e (e.assetId + e.date)}
			<p data-private>
				{labels[e.assetId]?.label ?? 'Ativo'} · {e.method} de {e.date
					.split('-')
					.reverse()
					.join('/')}
			</p>
		{/each}
	</div>
{/if}
<p class="mt-3 text-xs leading-relaxed text-text-muted">
	Aportes líquidos incluem reinvestimentos e descontam vendas e resgates. O
	rendimento inclui proventos dos ativos avaliados. O pagamento sai da carteira
	e por isso aparece com sinal negativo.
</p>
