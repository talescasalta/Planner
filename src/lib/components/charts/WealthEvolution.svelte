<script lang="ts">
	import WealthReconciliation from './WealthReconciliation.svelte';
	import {
		brl,
		brlAxis,
		gainClass,
		signedBrl,
		money,
		pct,
		monthName,
		monthShort
	} from '$lib/format';
	import { axisScale } from './scale';
	import {
		evolution,
		income,
		missingBalances,
		type WealthMonth
	} from '$lib/investments/wealth';
	let {
		history,
		labels
	}: { history: WealthMonth[]; labels: Record<string, { label: string }> } =
		$props();
	let limit = $state(12);
	let chosen = $state('');
	let points = $derived(evolution(history, limit));
	let last = $derived(points.at(-1));
	let index = $derived.by(() => {
		const i = points.findIndex((p) => p.month === chosen);
		return i < 0 ? points.length - 1 : i;
	});
	let selected = $derived(points[index]);
	const GUTTER = 60;
	let width = $state(640);
	let plot = $derived(Math.max(160, width - GUTTER - 8));
	let step = $derived(plot / Math.max(points.length, 1));
	const x = (i: number) => GUTTER + step * (i + 0.5);
	let axis = $derived(
		axisScale(
			[points[0]?.opening ?? 0, ...points.flatMap((p) => [p.base, p.closing])],
			3
		)
	);
	const y = (v: number) => 172 - (158 * (v - axis.min)) / (axis.max - axis.min);
	let peak = $derived(
		axisScale(
			points.flatMap((p) => [p.purchases, p.withdrawals, Math.abs(p.gain)]),
			2
		).max
	);
	const bar = (v: number) => (v / peak) * 52;
	const missing = (p: WealthMonth) =>
		p.gaps > 0 && p.closing === 0 && !p.measured;
	const xy = (i: number, v: number) => x(i) + ',' + y(v);
	let incomplete = $derived(points.filter((p) => p.gaps).length);

	let unknown = $derived(
		points.length ? missingBalances(points) : { opening: true, closing: true }
	);
	let portfolioRate = $derived(compound(points.map((p) => p.rate)));
	let cdiRate = $derived(compound(points.map((p) => p.cdi)));
	function compound(values: (number | null)[]) {
		if (values.some((v) => v === null)) return null;
		return values.reduce<number>((n, v) => n * (1 + (v ?? 0)), 1) - 1;
	}
	function select(event: PointerEvent) {
		const left = (event.currentTarget as HTMLElement).getBoundingClientRect()
			.left;
		const i = Math.floor((event.clientX - left - GUTTER) / step);
		if (points[i]) chosen = points[i].month;
	}
</script>

{#snippet value(
	label: string,
	n: number | null,
	signed = false,
	currency = 'BRL'
)}
	<div class="min-w-0">
		<dt class="text-xs text-text-muted">{label}</dt>
		<dd
			data-private
			class="mt-1 text-sm font-semibold tabular-nums [overflow-wrap:anywhere] {signed &&
			n !== null
				? n < 0
					? 'text-expense'
					: 'text-income'
				: ''}"
		>
			{n === null
				? '—'
				: signed && currency === 'BRL'
					? signedBrl(n)
					: money(n, currency)}
		</dd>
	</div>
{/snippet}

{#snippet headline(name: string, text: string, tone = 'text-text')}
	<div class="min-w-0">
		<dt class="text-xs text-text-muted">{name}</dt>
		<dd
			class="mt-1 text-lg font-semibold [overflow-wrap:anywhere] sm:text-xl {tone}"
		>
			{text}
		</dd>
	</div>
{/snippet}

<section aria-label="Evolução patrimonial" class="space-y-4">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<h2 class="text-lg font-semibold">Evolução patrimonial</h2>
		<div class="flex flex-wrap gap-1" role="group" aria-label="Intervalo">
			{#each [3, 6, 12, 24, 0] as n (n)}
				<button
					type="button"
					aria-pressed={limit === n}
					class="rounded-md px-3 py-2 text-xs font-medium {limit === n
						? 'bg-primary text-white'
						: 'border border-border bg-surface'}"
					onclick={() => {
						limit = n;
						chosen = '';
					}}>{n ? n + 'M' : 'Desde o início'}</button
				>
			{/each}
		</div>
	</div>
	{#if last && selected}
		<div class="rounded-xl border border-border bg-surface p-4 sm:p-5">
			<p class="text-xs text-text-muted">
				{monthShort(points[0].month)} – {monthShort(last.month)} · {points.length}
				{points.length === 1 ? 'mês' : 'meses'} de histórico
			</p>
			<dl class="mt-3 grid grid-cols-2 gap-4 lg:grid-cols-4">
				{@render headline(
					'Saldo final cotado',
					unknown.closing ? '—' : brl(last.closing)
				)}
				{@render headline(
					'Variação no período',
					unknown.opening || unknown.closing ? '—' : signedBrl(last.change)
				)}
				{@render headline(
					incomplete ? 'Rendimento parcial' : 'Rendimento',
					points.some((p) => p.measured) ? signedBrl(last.gains) : '—',
					gainClass(points.some((p) => p.measured) ? last.gains : null)
				)}
				{@render headline(
					'Carteira × CDI',
					`${pct(portfolioRate)} × ${pct(cdiRate)}`
				)}
			</dl>
			{#if portfolioRate === null}
				<p class="mt-2 text-xs text-text-muted">
					A rentabilidade do período não é calculada quando falta cotação em
					algum mês.
				</p>
			{/if}
			<div class="mt-6 flex flex-wrap gap-x-4 gap-y-1 text-xs">
				<span
					><i class="mr-1 inline-block size-2 rounded-full bg-indigo-500"
					></i>{incomplete
						? 'Saldo sem rendimento apurado'
						: 'Base de capital'}</span
				>
				<span
					><i class="mr-1 inline-block size-2 rounded-full bg-emerald-500"
					></i>{incomplete ? 'Ganho parcial' : 'Ganho acumulado'}</span
				>
				<span
					><i class="mr-1 inline-block size-2 rounded-full bg-rose-500"
					></i>{incomplete ? 'Perda parcial' : 'Perda acumulada'}</span
				>
			</div>
			<div
				bind:clientWidth={width}
				onpointermove={select}
				onpointerdown={select}
				role="presentation"
				class="mt-1 touch-pan-y"
			>
				<svg width="100%" height="202" aria-hidden="true">
					{#each axis.ticks as tick (tick)}
						<line
							x1={GUTTER}
							x2={GUTTER + plot}
							y1={y(tick)}
							y2={y(tick)}
							class="stroke-border"
						/>
						<text
							data-private
							x={GUTTER - 6}
							y={y(tick) + 4}
							text-anchor="end"
							class="fill-text-muted text-[10px]">{brlAxis(tick)}</text
						>
					{/each}
					{#each points as p, position (p.month)}
						{const i = $derived(position - 1)}
						{const prev = $derived(
							points[i] ?? {
								...p,
								base: p.opening,
								closing: p.opening,
								gains: 0
							}
						)}
						{const from = $derived(Math.max(-0.5, i))}
						{#if !missing(prev) && !missing(p) && (position || !p.issues.some((g) => g.opening === null))}
							{const a = $derived(xy(from, prev.base))}
							{const b = $derived(xy(from, prev.closing))}
							{const c = $derived(xy(i + 1, p.closing))}
							{const d = $derived(xy(i + 1, p.base))}
							<polygon
								points={[xy(from, 0), a, d, xy(i + 1, 0)].join(' ')}
								fill="#6366f1"
								opacity=".16"
							/>
							{#if prev.gains * p.gains < 0}
								{const t = $derived(prev.gains / (prev.gains - p.gains))}
								{const cross = $derived(
									xy(i + t, prev.base + (p.base - prev.base) * t)
								)}
								<polygon
									points={[a, b, cross].join(' ')}
									fill={prev.gains < 0 ? '#f43f5e' : '#10b981'}
									opacity=".55"
								/>
								<polygon
									points={[d, c, cross].join(' ')}
									fill={p.gains < 0 ? '#f43f5e' : '#10b981'}
									opacity=".55"
								/>
							{:else}
								<polygon
									points={[a, b, c, d].join(' ')}
									fill={prev.gains + p.gains < 0 ? '#f43f5e' : '#10b981'}
									opacity=".55"
								/>
							{/if}
							<polyline
								points={a + ' ' + d}
								stroke="#6366f1"
								stroke-width="2"
								fill="none"
							/>
							<polyline
								points={b + ' ' + c}
								class="stroke-text"
								stroke-width="2"
								fill="none"
								stroke-dasharray={p.gaps ? '4 3' : undefined}
							/>
						{/if}
					{/each}
					<line
						x1={x(index)}
						x2={x(index)}
						y1="8"
						y2="175"
						stroke-dasharray="3 3"
						class="stroke-text-muted"
					/>
					{#if !missing(selected)}<circle
							cx={x(index)}
							cy={y(selected.closing)}
							r="4"
							class="fill-text"
						/>{/if}
					{#each points as p, i (p.month)}
						{#if i % Math.max(1, Math.ceil(56 / step)) === 0}
							<text
								x={x(i)}
								y="194"
								text-anchor="middle"
								class="fill-text-muted text-[10px]">{monthShort(p.month)}</text
							>
						{/if}
					{/each}
				</svg>
				<h3 class="mt-5 text-sm font-semibold">O que mudou em cada mês</h3>
				<div class="mt-1 mb-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
					<span
						><i class="mr-1 inline-block size-2 rounded-full bg-indigo-500"
						></i>Aportes</span
					>
					<span
						><i class="mr-1 inline-block size-2 rounded-full bg-amber-600"
						></i>Vendas e resgates</span
					>
					<span
						><i class="mr-1 inline-block size-2 rounded-full bg-income"
						></i>Rendimento</span
					>
				</div>
				<svg width="100%" height="124" aria-hidden="true">
					<line
						x1={GUTTER}
						x2={GUTTER + plot}
						y1="62"
						y2="62"
						class="stroke-text-muted"
					/>
					{#each [peak, 0, -peak] as tick (tick)}
						<text
							data-private
							x={GUTTER - 6}
							y={66 - bar(tick)}
							text-anchor="end"
							class="fill-text-muted text-[10px]">{brlAxis(tick)}</text
						>
					{/each}
					{#each points as p, i (p.month)}
						{const w = $derived(Math.min(17, step * 0.27))}
						<g opacity={i === index ? 1 : 0.72}>
							{#each [p.purchases, -p.withdrawals, p.gain] as v, j (j)}
								<rect
									x={x(i) + (j - 1.5) * w}
									y={62 - Math.max(0, bar(v))}
									width={w * 0.92}
									height={Math.abs(bar(v))}
									fill={j === 0
										? '#6366f1'
										: j === 1
											? '#d97706'
											: v < 0
												? '#e11d48'
												: '#059669'}
								/>
							{/each}
						</g>
					{/each}
					<line
						x1={x(index)}
						x2={x(index)}
						y1="4"
						y2="120"
						stroke-dasharray="3 3"
						class="stroke-text-muted"
					/>
				</svg>
			</div>
			<label class="flex items-center gap-3 text-sm font-medium">
				<span class="shrink-0">{monthName(selected.month)}</span>
				<input
					aria-label="Mês em detalhe"
					aria-valuetext={monthName(selected.month)}
					class="h-8 min-w-0 flex-1 accent-indigo-600"
					type="range"
					min="0"
					max={points.length - 1}
					value={index}
					oninput={(e) =>
						(chosen = points[e.currentTarget.valueAsNumber].month)}
				/>
			</label>
		</div>
		<div class="rounded-xl border border-border bg-surface p-4 sm:p-5">
			<h3 class="font-semibold">Como o saldo chegou até aqui</h3>
			<WealthReconciliation {points} {labels} />
		</div>
		<div class="rounded-xl border border-border bg-surface p-4 sm:p-5">
			<h3 class="mb-4 font-semibold">
				{monthName(selected.month)} · Detalhamento
			</h3>
			<dl class="grid grid-cols-2 gap-4 sm:grid-cols-4">
				{@render value('Compras e aplicações', selected.purchases)}
				{@render value('Vendas e resgates', selected.withdrawals)}
				{@render value(
					selected.gaps ? 'Rendimento parcial do mês' : 'Rendimento do mês',
					selected.measured ? selected.gain : null,
					true
				)}
				{@render value(
					'Saldo cotado',
					missing(selected) ? null : selected.closing
				)}
				{@render value('Dividendos', selected.dividends)}
				{@render value('Juros e JCP', selected.interest)}
				{@render value('Outros proventos', selected.otherIncome)}
				{@render value('Lucro ou perda nas vendas', selected.realized, true)}
				{@render value(
					'Variação não realizada',
					selected.realized === null || !selected.measured
						? null
						: selected.gain - income(selected) - selected.realized,
					true
				)}
				{@render value(
					'Aportes líquidos acumulados',
					selected.contributions,
					true
				)}
				{@render value(
					'Rendimento acumulado',
					points.slice(0, index + 1).some((p) => p.measured)
						? selected.gains
						: null,
					true
				)}
				{@render value('Proventos acumulados', selected.payouts)}
			</dl>
			<p class="mt-4 text-xs text-text-muted">
				Carteira {pct(selected.rate)} · CDI {pct(selected.cdi)}
				{selected.gaps ? '· Mês com cobertura parcial' : ''}
			</p>
			{#each selected.foreign ?? [] as account (account.assetId)}
				<section class="mt-4 border-t border-border pt-4">
					<h4 class="text-sm font-semibold">
						{labels[account.assetId]?.label ?? account.currency} · {account.currency}
					</h4>
					{#if account.estimated}<p class="mt-1 text-xs text-text-muted">
							Valoração estimada com cotas registradas e PTAX.
						</p>{/if}
					<dl class="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
						{@render value(
							'Saldo inicial',
							account.opening,
							false,
							account.currency
						)}
						{@render value(
							'Aportes',
							account.deposits,
							false,
							account.currency
						)}
						{@render value(
							'Resgates',
							account.withdrawals,
							false,
							account.currency
						)}
						{@render value(
							'Saldo final',
							account.closing,
							false,
							account.currency
						)}
						{@render value(
							'Rendimento em ' + account.currency,
							account.gain,
							true,
							account.currency
						)}
						{@render value('Rendimento convertido', account.gainBrl, true)}
						{@render value('Efeito do câmbio', account.fxEffect, true)}
					</dl>
					<p class="mt-2 text-xs text-text-muted">
						O rendimento na moeda da conta é convertido pela cotação de
						fechamento. A diferença para o resultado em reais é o efeito do
						câmbio. O traço indica dados insuficientes.
					</p>
				</section>
			{/each}
			<details
				class="mt-4 border-t border-border pt-3 text-xs leading-relaxed text-text-muted"
			>
				<summary class="cursor-pointer font-medium text-text"
					>Como interpretar os valores</summary
				>
				<p class="mt-2">
					Aportes líquidos são compras e aplicações menos vendas, resgates e
					amortizações. Incluem reinvestimentos. Sem extrato de caixa, não é
					possível identificar quanto veio exclusivamente do seu bolso.
				</p>
				<p>
					A base soma saldo inicial, aportes líquidos e ajustes de cobertura,
					descontando proventos pagos. A linha do saldo inclui o rendimento
					acumulado. O saldo inicial pode conter ganhos anteriores ao histórico
					importado.
				</p>
				<p>
					O rendimento inclui a variação dos ativos e os proventos. O resultado
					das vendas usa o custo médio desde a compra e pode incluir ganhos de
					meses anteriores. Não some esse resultado ao rendimento. O traço
					indica dados insuficientes.
				</p>
				<p>
					Comparamos as taxas mensais encadeadas da carteira (Dietz modificado)
					e do CDI publicado. O mês em curso é parcial.
				</p>
			</details>
		</div>
	{:else}
		<p class="rounded-lg border border-border p-5 text-sm text-text-muted">
			Sem histórico para este titular. Importe movimentações e posições para
			acompanhar a evolução.
		</p>
	{/if}
</section>
