<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import WealthEvolution from '$lib/components/charts/WealthEvolution.svelte';
	import ReturnGauge from '$lib/components/charts/ReturnGauge.svelte';
	import AppliedVsGrossChart from '$lib/components/charts/AppliedVsGrossChart.svelte';
	import { classColor } from '$lib/investments/classes';
	import {
		brl,
		cdiClass,
		dateBr,
		dayShort,
		gainClass,
		monthName,
		monthShort,
		pct,
		percentOfCdi,
		signedBrl,
		signedPct,
		signedQuantity
	} from '$lib/format';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	// Two questions used to share one long page: how a period is going (a
	// day, a month or a year), and how the whole history compares to the CDI.
	// Splitting them keeps each half short enough to read without scrolling
	// past the answer.
	type Period = 'dia' | 'mes' | 'ano';
	type View = Period | 'historico' | 'evolucao';
	let view = $derived<View>(
		page.url.searchParams.get('view') === 'evolucao' ? 'evolucao' : 'mes'
	);
	const VIEWS = [
		{ id: 'dia', label: 'Dia' },
		{ id: 'mes', label: 'Mês' },
		{ id: 'ano', label: 'Ano' },
		{ id: 'evolucao', label: 'Evolução' },
		{ id: 'historico', label: 'Histórico' }
	] as const;

	// Each period keeps its own selection, so switching tabs and back does not
	// lose the day or month being read.
	let selected = $state<Record<Period, number>>({ dia: 0, mes: 0, ano: 0 });
	let ownerFilter: 'todos' | 'meus' = $state('todos');
	let onlyMovers = $state(true);

	let periodKind = $derived<Period>(
		view === 'historico' || view === 'evolucao' ? 'mes' : view
	);
	let periods = $derived(
		periodKind === 'dia'
			? data.days
			: periodKind === 'ano'
				? data.years
				: data.months
	);
	let month = $derived(periods[selected[periodKind]]);

	const IN_PERIOD: Record<Period, string> = {
		dia: 'no dia',
		mes: 'no mês',
		ano: 'no ano'
	};
	function periodName(key: string): string {
		if (periodKind === 'dia') return dayShort(key);
		if (periodKind === 'ano') return key;
		return monthName(key);
	}
	function periodShort(key: string): string {
		if (periodKind === 'dia') return dayShort(key);
		if (periodKind === 'ano') return key;
		return monthShort(key);
	}
	// Two different reasons a holding has no rate this month, both meaning the
	// same thing for every ranking on this page: do not show a number.
	const unmeasured = (asset: { unpriced: boolean; divergent: boolean }) =>
		asset.unpriced || asset.divergent;
	let rows = $derived.by(() => {
		if (!month) return [];
		return month.assets.filter((asset) => {
			const info = data.labels[asset.assetId];
			if (ownerFilter === 'meus' && info?.owner !== data.currentUserId)
				return false;
			// A holding that neither moved nor could be measured adds nothing.
			if (onlyMovers && !unmeasured(asset) && Math.abs(asset.gain) < 0.005)
				return false;
			return true;
		});
	});

	// Largest gains first, then the unmeasured ones at the end.
	let sortedRows = $derived(
		[...rows].sort((a, b) => {
			if (unmeasured(a) !== unmeasured(b)) return unmeasured(a) ? 1 : -1;
			return b.gain - a.gain;
		})
	);

	// The money-weighted rate since the first contribution, which answers a
	// different question from the month picker above it.
	let perf = $derived(data.performance.sinceInception);
	let incomeMax = $derived(Math.max(1, ...data.income.map((i) => i.recurring)));
	let maturityMonths = $derived(data.income.filter((i) => i.maturity > 0));

	// Two different questions about the same month: what moved the most, and
	// what moved the patrimony the most. A 12% jump on a small holding wins the
	// first and barely registers in the second.
	const TOP = 6;
	let measured = $derived(rows.filter((row) => !unmeasured(row)));
	let byVariation = $derived(
		[...measured]
			.filter((row) => row.returnRate !== null)
			.sort((a, b) => Math.abs(b.returnRate ?? 0) - Math.abs(a.returnRate ?? 0))
			.slice(0, TOP)
	);
	let byImpact = $derived(
		[...measured]
			.sort((a, b) => Math.abs(b.gain) - Math.abs(a.gain))
			.slice(0, TOP)
	);
	let maxVariation = $derived(
		Math.max(0.0001, ...byVariation.map((row) => Math.abs(row.returnRate ?? 0)))
	);
	let maxImpact = $derived(
		Math.max(1, ...byImpact.map((row) => Math.abs(row.gain)))
	);
	const barWidth = (value: number | null, max: number) =>
		Math.min(100, (Math.abs(value ?? 0) / max) * 100);

	const label = (assetId: string) => data.labels[assetId]?.label ?? '—';
	const color = (assetId: string) =>
		classColor(data.labels[assetId]?.assetClass ?? 'outro');
</script>

<svelte:head>
	<title>Rendimento</title>
</svelte:head>

<div class="mx-auto max-w-6xl space-y-6 p-4">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<div
			class="inline-flex flex-wrap rounded-lg border border-gray-200 bg-gray-50 p-0.5 text-sm"
			role="tablist"
			aria-label="Período do rendimento"
		>
			{#each VIEWS as option (option.id)}
				<button
					type="button"
					role="tab"
					aria-selected={view === option.id}
					onclick={() => (view = option.id)}
					class={view === option.id
						? 'rounded-md bg-surface px-3 py-1.5 font-medium text-gray-900 shadow-sm'
						: 'rounded-md px-3 py-1.5 text-gray-600 hover:text-gray-900'}
				>
					{option.label}
				</button>
			{/each}
		</div>
		{#if data.owners.length > 1 || (view === 'evolucao' && !data.owners.includes(data.currentUserId) && data.owners.length)}
			<select
				aria-label="Titular dos investimentos"
				bind:value={ownerFilter}
				class="rounded border border-gray-300 px-2 py-1 text-sm text-gray-700"
			>
				<option value="todos">Todos do grupo</option>
				<option value="meus">Só os meus</option>
			</select>
		{/if}
	</div>

	{#if data.months.length === 0}
		<div
			class="rounded-lg border border-gray-200 bg-surface p-8 text-center text-sm text-gray-500"
		>
			O rendimento aparece depois da primeira importação da B3.
			<a
				class="text-blue-700 underline"
				href={resolve('/app/investments/import')}>Importar agora</a
			>.
		</div>
	{:else if view === 'evolucao'}
		<WealthEvolution
			labels={data.labels}
			history={ownerFilter === 'meus' ? data.personalWealth : data.wealth}
		/>
	{:else if view !== 'historico'}
		<!-- ======================= DIA / MÊS / ANO ======================= -->
		<div class="flex flex-wrap gap-2">
			{#each periods as m, index (m.key)}
				<button
					type="button"
					onclick={() => (selected[periodKind] = index)}
					class={index === selected[periodKind]
						? 'rounded bg-primary px-3 py-1.5 text-sm font-medium text-white'
						: 'rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50'}
				>
					<span class="sm:hidden">{periodShort(m.key)}</span>
					<span class="hidden sm:inline">{periodName(m.key)}</span>
				</button>
			{/each}
		</div>

		{#if periodKind === 'dia'}
			<p class="text-xs text-gray-500">
				Cada dia é medido do fechamento do dia útil anterior. Fundos e
				previdência só mudam quando a CVM publica a cota, com uns dois dias de
				atraso — até lá aparecem parados e o movimento cai no dia da publicação.
			</p>
		{/if}

		{#if month}
			<div class="grid gap-4 lg:grid-cols-[260px_1fr]">
				<div
					class="flex items-center justify-center rounded-lg border border-gray-200 bg-surface p-4"
				>
					<ReturnGauge
						portfolio={month.returnRate}
						cdi={month.cdiRate}
						label={periodName(month.key)}
						centerValue={brl(month.endValue)}
						centerCaption={`${signedBrl(month.gain)} ${IN_PERIOD[periodKind]}`}
						percentOfCdi={month.percentOfCdi}
					/>
				</div>
				<div class="grid gap-3 sm:grid-cols-2">
					<div class="rounded-lg border border-gray-200 bg-surface p-4">
						<p class="text-xs text-gray-500">
							Rendeu {IN_PERIOD[periodKind]}
						</p>
						<p class={`mt-1 text-2xl font-semibold ${gainClass(month.gain)}`}>
							{signedBrl(month.gain)}
						</p>
						<p class="mt-1 text-[11px] text-gray-500">
							{brl(month.startValue)} → {brl(month.endValue)}, com
							{brl(month.netFlow)} de aportes líquidos
						</p>
					</div>
					<div class="rounded-lg border border-gray-200 bg-surface p-4">
						<p class="text-xs text-gray-500">Rentabilidade</p>
						<p
							class={`mt-1 text-2xl font-semibold ${gainClass(month.returnRate)}`}
						>
							{signedPct(month.returnRate)}
						</p>
						<p class="mt-1 text-[11px] text-gray-500">
							CDI do período: {pct(month.cdiRate)}
						</p>
					</div>
					<div
						class="rounded-lg border border-gray-200 bg-surface p-4 sm:col-span-2"
					>
						<p class="text-xs text-gray-500">Equivalente a</p>
						<p
							class={`mt-1 text-2xl font-semibold ${cdiClass(month.percentOfCdi)}`}
						>
							{percentOfCdi(month.percentOfCdi)}
						</p>
						<p class="mt-1 text-[11px] text-gray-500">
							Período de {dateBr(month.start)} a {dateBr(
								month.end
							)}{month.cdiEstimatedFrom
								? `. CDI publicado até ${dateBr(month.cdiThrough)}; a partir de ${dateBr(month.cdiEstimatedFrom)}, estimado pela última taxa`
								: ''}.
						</p>
					</div>
				</div>
			</div>

			{#if month.cdiStale}
				<div
					class="rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
				>
					A série do CDI está parada em {dateBr(month.cdiThrough)} — mais atrasada
					do que o dia ou dois que o Banco Central costuma levar para publicar, o
					que indica falha na sincronização. O "% do CDI" está mais alto do que ficará
					quando a série for atualizada.
				</div>
			{/if}

			{#if month.unpricedCount > 0}
				<div
					class="rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
				>
					{month.unpricedCount}
					{month.unpricedCount === 1 ? 'ativo ficou' : 'ativos ficaram'} fora da conta
					por não ter preço público no período — alguns papéis bancários (LCA, LCI
					e CDB) não têm cotação publicada, e papéis recém-listados não têm histórico.
					Eles seguem no patrimônio, apenas não entram nesta rentabilidade.
				</div>
			{/if}

			{#if month.divergentCount > 0}
				<div
					class="rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
				>
					{month.divergentCount}
					{month.divergentCount === 1 ? 'ativo ficou' : 'ativos ficaram'} fora da
					conta porque a posição importada da B3 mostra uma quantidade que a movimentação
					não explica — normalmente uma compra que só existe no arquivo de negociação,
					cuja liquidação nunca foi importada. Sem esse evento o aporte entraria como
					lucro, então o período não é medido. Importe a movimentação do mês da compra
					em
					<a class="underline" href={resolve('/app/investments/import')}
						>Importar</a
					>.
				</div>
			{/if}

			<div class="grid gap-4 lg:grid-cols-2">
				<div class="rounded-lg border border-gray-200 bg-surface p-4">
					<h2 class="text-sm font-semibold text-gray-900">Quem mais variou</h2>
					<p class="mt-1 text-xs text-gray-500">
						Movimento percentual, independente do tamanho da posição.
					</p>
					<div class="mt-3 space-y-1">
						{#each byVariation as row (row.assetId)}
							<div class="flex items-center gap-2 text-xs">
								<span
									class="flex w-28 items-center gap-1.5 truncate text-gray-700"
								>
									<span
										class="inline-block h-2 w-2 shrink-0 rounded-full"
										style={`background:${color(row.assetId)}`}
									></span>
									<span class="truncate">{label(row.assetId)}</span>
								</span>
								<div class="flex flex-1 items-center">
									<div class="flex h-4 w-1/2 justify-end">
										{#if (row.returnRate ?? 0) < 0}
											<div
												class="h-4 rounded-l bg-red-400"
												style={`width: ${barWidth(row.returnRate, maxVariation)}%`}
											></div>
										{/if}
									</div>
									<div class="h-4 w-px bg-gray-300"></div>
									<div class="flex h-4 w-1/2">
										{#if (row.returnRate ?? 0) > 0}
											<div
												class="h-4 rounded-r bg-emerald-500"
												style={`width: ${barWidth(row.returnRate, maxVariation)}%`}
											></div>
										{/if}
									</div>
								</div>
								<span class={`w-16 text-right ${gainClass(row.returnRate)}`}
									>{signedPct(row.returnRate)}</span
								>
							</div>
						{/each}
					</div>
				</div>

				<div class="rounded-lg border border-gray-200 bg-surface p-4">
					<h2 class="text-sm font-semibold text-gray-900">
						Quem mais pesou no patrimônio
					</h2>
					<p class="mt-1 text-xs text-gray-500">
						Impacto em reais — o que realmente moveu o total.
					</p>
					<div class="mt-3 space-y-1">
						{#each byImpact as row (row.assetId)}
							<div class="flex items-center gap-2 text-xs">
								<span
									class="flex w-28 items-center gap-1.5 truncate text-gray-700"
								>
									<span
										class="inline-block h-2 w-2 shrink-0 rounded-full"
										style={`background:${color(row.assetId)}`}
									></span>
									<span class="truncate">{label(row.assetId)}</span>
								</span>
								<div class="flex flex-1 items-center">
									<div class="flex h-4 w-1/2 justify-end">
										{#if row.gain < 0}
											<div
												class="h-4 rounded-l bg-red-400"
												style={`width: ${barWidth(row.gain, maxImpact)}%`}
											></div>
										{/if}
									</div>
									<div class="h-4 w-px bg-gray-300"></div>
									<div class="flex h-4 w-1/2">
										{#if row.gain > 0}
											<div
												class="h-4 rounded-r bg-emerald-500"
												style={`width: ${barWidth(row.gain, maxImpact)}%`}
											></div>
										{/if}
									</div>
								</div>
								<span class={`w-24 text-right ${gainClass(row.gain)}`}
									>{signedBrl(row.gain)}</span
								>
							</div>
						{/each}
					</div>
				</div>
			</div>

			<div class="rounded-lg border border-gray-200 bg-surface p-4">
				<div class="mb-3 flex flex-wrap items-center justify-between gap-3">
					<h2 class="text-sm font-semibold text-gray-900">Por ativo</h2>
					<label class="flex items-center gap-2 text-xs text-gray-600">
						<input type="checkbox" bind:checked={onlyMovers} class="rounded" />
						Esconder quem não se mexeu
					</label>
				</div>

				<!-- Desktop: full table -->
				<div class="hidden overflow-x-auto sm:block">
					<table class="w-full text-left text-sm">
						<thead>
							<tr class="border-b text-xs text-gray-500">
								<th class="py-1 pr-2">Ativo</th>
								<th class="py-1 pr-2 text-right">Início</th>
								<th class="py-1 pr-2 text-right">Fim</th>
								<th class="py-1 pr-2 text-right">Aportes</th>
								<th class="py-1 pr-2 text-right">Rendeu</th>
								<th class="py-1 pr-2 text-right">%</th>
								<th class="py-1 text-right">% do CDI</th>
							</tr>
						</thead>
						<tbody>
							{#each sortedRows as row (row.assetId)}
								<tr class="border-b border-gray-100">
									<td class="py-1 pr-2 font-medium text-gray-900">
										<span class="inline-flex items-center gap-1.5">
											<span
												class="inline-block h-2 w-2 rounded-full"
												style={`background:${color(row.assetId)}`}
											></span>
											{label(row.assetId)}
										</span>
										{#if row.unpriced}
											<span class="block text-[10px] text-amber-700"
												>sem preço no período</span
											>
										{:else if row.divergent}
											<span class="block text-[10px] text-amber-700">
												posição divergente{row.unexplainedQuantity
													? ` (${signedQuantity(row.unexplainedQuantity)} sem movimentação)`
													: ''}
											</span>
										{/if}
									</td>
									<td class="py-1 pr-2 text-right text-gray-600"
										>{brl(row.startValue)}</td
									>
									<td class="py-1 pr-2 text-right text-gray-600"
										>{brl(row.endValue)}</td
									>
									<td class="py-1 pr-2 text-right text-gray-500">
										{row.netFlow === 0 ? '—' : signedBrl(row.netFlow)}
									</td>
									<td
										class={`py-1 pr-2 text-right font-medium ${unmeasured(row) ? 'text-gray-400' : gainClass(row.gain)}`}
									>
										{unmeasured(row) ? '—' : signedBrl(row.gain)}
									</td>
									<td
										class={`py-1 pr-2 text-right ${gainClass(row.returnRate)}`}
										>{signedPct(row.returnRate)}</td
									>
									<td class={`py-1 text-right ${cdiClass(row.percentOfCdi)}`}>
										{row.percentOfCdi === null
											? '—'
											: `${row.percentOfCdi.toFixed(0)}%`}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>

				<!-- Mobile: one card per holding -->
				<ul class="divide-y divide-gray-100 sm:hidden">
					{#each sortedRows as row (row.assetId)}
						<li class="flex items-center justify-between gap-3 py-2">
							<div class="min-w-0">
								<p
									class="flex items-center gap-1.5 truncate text-sm font-medium text-gray-900"
								>
									<span
										class="inline-block h-2 w-2 shrink-0 rounded-full"
										style={`background:${color(row.assetId)}`}
									></span>
									<span class="truncate">{label(row.assetId)}</span>
								</p>
								<p class="text-xs text-gray-500">
									{brl(row.endValue)}{row.netFlow !== 0
										? ` · ${signedBrl(row.netFlow)} aportes`
										: ''}
								</p>
							</div>
							<div class="text-right">
								{#if row.unpriced}
									<p class="text-xs text-amber-700">sem preço</p>
								{:else if row.divergent}
									<p class="text-xs text-amber-700">posição divergente</p>
								{:else}
									<p class={`text-sm font-medium ${gainClass(row.gain)}`}>
										{signedBrl(row.gain)}
									</p>
									<p class="text-[11px]">
										<span class={gainClass(row.returnRate)}
											>{signedPct(row.returnRate)}</span
										>
										<span class={`ml-1 ${cdiClass(row.percentOfCdi)}`}>
											{row.percentOfCdi === null
												? ''
												: `· ${row.percentOfCdi.toFixed(0)}% CDI`}
										</span>
									</p>
								{/if}
							</div>
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	{:else}
		<!-- ========================= HISTÓRICO ========================= -->
		<div class="rounded-lg border border-gray-200 bg-surface p-4">
			<h2 class="text-sm font-semibold text-gray-900">
				Valor aplicado × saldo bruto
			</h2>
			<p class="mt-1 mb-2 text-xs text-gray-500">
				Últimos 12 meses. A faixa entre as linhas é o ganho acumulado.
			</p>
			<AppliedVsGrossChart data={data.applied.points} />
			{#if data.applied.excludedCount > 0}
				<p class="mt-2 text-xs text-amber-700">
					{data.applied.excludedCount}
					{data.applied.excludedCount === 1 ? 'ativo fica' : 'ativos ficam'} fora
					desta curva ({brl(data.applied.excludedValue)}): não têm preço em todo
					o período, e entrariam como um degrau no mês em que aparecem.
				</p>
			{/if}
		</div>

		<div class="rounded-lg border border-gray-200 bg-surface p-4">
			<h2 class="text-sm font-semibold text-gray-900">Rentabilidade vs CDI</h2>
			{#if perf}
				<div class="mt-3 grid gap-4 sm:grid-cols-3">
					<div>
						<p class="text-xs text-gray-500">Sua carteira (a.a.)</p>
						<p
							class={`text-2xl font-semibold ${gainClass(perf.portfolioAnnual)}`}
						>
							{signedPct(perf.portfolioAnnual)}
						</p>
					</div>
					<div>
						<p class="text-xs text-gray-500">CDI no mesmo período (a.a.)</p>
						<p class="text-2xl font-semibold text-gray-600">
							{pct(perf.cdiAnnual)}
						</p>
					</div>
					<div>
						<p class="text-xs text-gray-500">Equivalente a</p>
						<p class={`text-2xl font-semibold ${cdiClass(perf.percentOfCdi)}`}>
							{percentOfCdi(perf.percentOfCdi, 1)}
						</p>
					</div>
				</div>
				<p class="mt-2 text-xs text-gray-500">
					Retorno ponderado pelo dinheiro (XIRR) de {dateBr(perf.from)} até {dateBr(
						perf.to
					)}, sobre aportes, resgates e proventos — cobrindo {data.performance.coveragePercent.toFixed(
						0
					)}% do patrimônio.
				</p>
				{#if data.performance.excludedLabels.length > 0}
					<div
						class="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800"
					>
						<p>
							<strong>Número pouco confiável.</strong> A B3 não registra o custo
							de entrada de {data.performance.excludedLabels.length} ativos ({(
								100 - data.performance.coveragePercent
							).toFixed(0)}% do patrimônio), que ficam fora da conta: eles
							chegaram por transferência de corretora ou são anteriores ao
							histórico disponível. Como o resultado é bem sensível a essas
							lacunas, trate-o como ordem de grandeza, não como medida.
						</p>
						<p class="mt-1">
							Para torná-lo confiável, informe o custo inicial de
							{data.performance.excludedLabels.join(', ')} em
							<a class="underline" href={resolve('/app/investments/taxes')}
								>IR a recolher</a
							>.
						</p>
					</div>
				{/if}
			{:else}
				<p class="mt-3 text-sm text-gray-500">
					Ainda não há dados suficientes para calcular a rentabilidade. É
					preciso ter movimentações importadas e a série do CDI, que o cron
					busca no Banco Central.
				</p>
			{/if}

			{#if data.performance.curve.length >= 2}
				<div class="mt-4 border-t border-gray-100 pt-3">
					<p class="mb-2 text-xs text-gray-500">
						Evolução comparada (base 100 em {dateBr(
							data.performance.curve[0].date
						)}) — carteira <span class="font-medium text-blue-700">azul</span>,
						CDI
						<span class="font-medium text-gray-500">cinza</span>
					</p>
					<div class="space-y-1">
						{#each data.performance.curve.slice(-10) as point (point.date)}
							<div class="flex items-center gap-2 text-xs">
								<span class="w-20 text-gray-500">{dateBr(point.date)}</span>
								<span class="w-16 text-right font-medium text-blue-700"
									>{point.portfolioIndex.toFixed(2)}</span
								>
								<span class="w-16 text-right text-gray-500"
									>{point.cdiIndex.toFixed(2)}</span
								>
							</div>
						{/each}
					</div>
				</div>
			{:else}
				<p class="mt-3 border-t border-gray-100 pt-3 text-xs text-gray-500">
					A curva diária vs CDI começa a existir conforme o cron registra as
					cotações — hoje há {data.performance.curve.length === 0
						? 'menos de dois dias'
						: 'apenas um dia'} de preços. Diferente do número acima, ela não depende
					de custo de entrada: compara o valor da carteira dia a dia, descontando
					aportes, então será a medida confiável daqui pra frente.
				</p>
			{/if}
		</div>

		<div class="rounded-lg border border-gray-200 bg-surface p-4">
			<h2 class="mb-2 text-sm font-semibold text-gray-900">
				Renda passiva mensal
			</h2>
			{#if data.income.length === 0}
				<p class="py-10 text-center text-sm text-gray-500">
					Importe a movimentação da B3 para ver rendimentos e juros.
				</p>
			{:else}
				<div class="space-y-1">
					{#each data.income as row (row.month)}
						<div class="flex items-center gap-2 text-xs">
							<span class="w-14 text-gray-500">{monthShort(row.month)}</span>
							<div class="h-4 flex-1 rounded bg-gray-100">
								<div
									class="h-4 rounded bg-emerald-500"
									style={`width: ${Math.max(2, (row.recurring / incomeMax) * 100)}%`}
								></div>
							</div>
							<span class="w-24 text-right text-gray-700"
								>{brl(row.recurring)}</span
							>
						</div>
					{/each}
				</div>
				{#if maturityMonths.length > 0}
					<p class="mt-3 border-t border-gray-100 pt-2 text-xs text-gray-500">
						Fora da série (juros liberados no vencimento do papel, referentes a
						todo o período de aplicação):
						{#each maturityMonths as row, index (row.month)}{index > 0
								? ', '
								: ' '}{monthShort(row.month)} — {brl(row.maturity)}{/each}
					</p>
				{/if}
			{/if}
		</div>
	{/if}
</div>
