import type { PageServerLoad, Actions } from './$types';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/types/database';
import { z } from 'zod';
import { fail } from '@sveltejs/kit';
import {
	READABLE_ACCESS_EMBED,
	filterByReadableAccess
} from '$lib/server/access';
import { getUserHouseholdId } from '$lib/server/household';
import { loadOnboardingFacts } from '$lib/server/onboarding';
import { supabaseAdmin } from '$lib/server/supabase';
import { loadCategoriesForUser } from '$lib/server/categories';
import { selectAllStrict } from '$lib/server/supabase-paging';
import { callLlm } from '$lib/server/llm';
import { checkPersistentRateLimit } from '$lib/server/rate-limit';
import {
	LLM_RATE_LIMIT,
	LLM_RATE_LIMIT_MESSAGE,
	isIsoMonth
} from '$lib/server/request-guards';
import {
	dashboardFlowKind,
	investmentFlowTotals
} from '$lib/server/dashboard-flows';
import {
	buildCategoryMap,
	countsTowardTotals,
	resolveTaxonomy,
	rowMonth,
	selectDashboardRows,
	type TransactionRow
} from '$lib/server/dashboard/rows';
import {
	aggregateBy,
	buildAboveNormal,
	buildCategoryBaselines,
	buildCategoryMonthTotals,
	buildCategoryTrend,
	buildHierarchy,
	buildMonthlyTrend,
	buildSavingsHistory,
	summarize
} from '$lib/server/dashboard/spending';
import {
	buildFixedVsVariable,
	buildInstallmentForecast,
	buildProjection,
	findNewMerchants
} from '$lib/server/dashboard/forecast';

async function fetchVisibleRows(
	supabase: SupabaseClient<Database>,
	userId: string,
	householdId: string
): Promise<Omit<TransactionRow, 'flow'>[]> {
	const select = `
			${READABLE_ACCESS_EMBED},
			id,
			amount,
			currency,
			date,
			description,
			clean_description,
			reference_month,
			review_status,
			is_transfer,
			financial_treatment_override,
			category_id,
			subcategory_id,
			owner_profile_id,
			paid_by_user_id,
			installment_number,
			installment_total,
			installment_group_key,
			category:categories!transactions_category_id_fkey ( id, name, parent_id, financial_treatment ),
			subcategory:categories!transactions_subcategory_id_fkey ( id, name, parent_id, financial_treatment ),
			owner_profile:financial_profiles ( id, name )
		`;
	const rows = await selectAllStrict<unknown>(
		'dados do dashboard',
		(from, to) =>
			filterByReadableAccess(
				supabaseAdmin
					.from('transactions')
					.select(select)
					.eq('household_id', householdId),
				userId
			)
				.order('id', { ascending: true })
				.range(from, to)
	);
	return rows as Omit<TransactionRow, 'flow'>[];
}

// Resolves each row's flow kind once, against the full category tree, so every
// aggregate below reads `row.flow` instead of guessing from the amount's sign.
async function loadDashboardRows(
	supabase: SupabaseClient<Database>,
	userId: string,
	householdId: string
) {
	const [rows, categoriesData] = await Promise.all([
		fetchVisibleRows(supabase, userId, householdId),
		loadCategoriesForUser(supabaseAdmin, householdId, userId, [], true)
	]);
	const categoryMap = buildCategoryMap(categoriesData);
	const transactions: TransactionRow[] = rows.map((row) => ({
		...row,
		flow: dashboardFlowKind(row, categoryMap)
	}));
	return { transactions, categoriesData, categoryMap };
}

async function loadPayerNames(transactions: TransactionRow[]) {
	const payerIds = Array.from(
		new Set(
			transactions
				.map((transaction) => transaction.paid_by_user_id)
				.filter((id): id is string => !!id)
		)
	);
	if (payerIds.length === 0) return new Map<string, string>();
	const { data } = await supabaseAdmin
		.from('profiles')
		.select('user_id, display_name')
		.in('user_id', payerIds);
	return new Map(
		(data ?? []).map((profile) => [
			profile.user_id,
			profile.display_name ?? 'Sem nome'
		])
	);
}

export const load: PageServerLoad = async ({
	url,
	locals: { supabase, safeGetSession }
}) => {
	const empty = {
		monthOptions: [] as string[],
		selectedMonth: '',
		previousMonth: '',
		summary: summarize([]),
		previousSummary: summarize([]),
		monthlyTrend: [] as ReturnType<typeof buildMonthlyTrend>,
		expenseHierarchy: [] as ReturnType<typeof buildHierarchy>,
		totalExpenses: 0,
		categoryTrend: { months: [], series: [], points: [] } as ReturnType<
			typeof buildCategoryTrend
		>,
		categoryBaselines: {} as Record<string, number>,
		aboveNormal: [] as ReturnType<typeof buildAboveNormal>,
		savingsHistory: [] as ReturnType<typeof buildSavingsHistory>,
		investmentFlows: {
			contributions: 0,
			redemptions: 0,
			investmentIncome: 0,
			net: 0,
			newCapital: 0
		},
		fixedVsVariable: {
			fixedTotal: 0,
			variableTotal: 0,
			topFixed: []
		} as ReturnType<typeof buildFixedVsVariable>,
		installmentForecast: { months: [], totalCommitted: 0 } as ReturnType<
			typeof buildInstallmentForecast
		>,
		projection: null as ReturnType<typeof buildProjection>,
		byProfile: [] as ReturnType<typeof aggregateBy>,
		byPayer: [] as ReturnType<typeof aggregateBy>,
		filteredTransactions: [] as {
			id: string;
			date: string;
			description: string;
			amount: number;
			currency: string | null;
			category_id: string | null;
			subcategory_id: string | null;
		}[],
		recentTransactions: [] as TransactionRow[],
		profiles: [] as { id: string; name: string }[],
		categories: [] as { id: string; name: string }[],
		filters: { profileId: '', categoryId: '', reviewStatus: '' },
		onboarding: null as Awaited<ReturnType<typeof loadOnboardingFacts>>
	};

	const { user } = await safeGetSession();
	if (!user) return empty;

	const householdId = await getUserHouseholdId(supabase, user.id);
	if (!householdId) {
		return {
			...empty,
			onboarding: await loadOnboardingFacts(supabaseAdmin, null)
		};
	}

	const [{ transactions, categoriesData, categoryMap }, onboarding] =
		await Promise.all([
			loadDashboardRows(supabase, user.id, householdId),
			loadOnboardingFacts(supabaseAdmin, householdId)
		]);
	if (transactions.length === 0) return { ...empty, onboarding };
	const {
		monthOptions,
		selectedMonth,
		previousMonth,
		previousRows,
		filtered,
		filteredAll,
		filteredVisibleAllMonths,
		filters
	} = selectDashboardRows(transactions, url);
	const [payerNameById, { data: profilesData }] = await Promise.all([
		loadPayerNames(filtered),
		supabaseAdmin
			.from('financial_profiles')
			.select('id, name')
			.eq('household_id', householdId)
			.order('name')
	]);

	const hierarchy = buildHierarchy(filtered, categoryMap);
	const categoryMonthTotals = buildCategoryMonthTotals(
		filteredVisibleAllMonths,
		categoryMap
	);
	const savingsHistory = buildSavingsHistory(filteredVisibleAllMonths);
	const resolvedFiltered = filtered.map((t) => {
		const { category, subcategory } = resolveTaxonomy(t, categoryMap);
		return {
			id: t.id,
			date: t.date,
			description: t.description,
			amount: Number(t.amount),
			currency: t.currency,
			category_id: category?.id ?? null,
			subcategory_id: subcategory?.id ?? null
		};
	});

	return {
		monthOptions,
		selectedMonth,
		previousMonth,
		summary: summarize(filtered, categoryMap),
		previousSummary: summarize(previousRows, categoryMap),
		monthlyTrend: buildMonthlyTrend(filteredVisibleAllMonths),
		expenseHierarchy: hierarchy,
		totalExpenses: hierarchy.reduce((s, n) => s + n.total, 0),
		categoryTrend: buildCategoryTrend(categoryMonthTotals),
		categoryBaselines: buildCategoryBaselines(
			categoryMonthTotals,
			selectedMonth
		),
		aboveNormal: buildAboveNormal(categoryMonthTotals, selectedMonth),
		savingsHistory,
		investmentFlows: investmentFlowTotals(filteredAll, categoryMap),
		fixedVsVariable: buildFixedVsVariable(
			filteredVisibleAllMonths,
			selectedMonth
		),
		installmentForecast: buildInstallmentForecast(
			filteredVisibleAllMonths,
			selectedMonth
		),
		projection: buildProjection(
			filtered,
			selectedMonth,
			savingsHistory,
			new Date()
		),
		byProfile: aggregateBy(filtered, (t) => ({
			id: t.owner_profile?.id ?? 'unknown',
			name: t.owner_profile?.name ?? 'Sem atribuição'
		})),
		byPayer: aggregateBy(filtered, (t) => ({
			id: t.paid_by_user_id ?? 'unknown',
			name: t.paid_by_user_id
				? (payerNameById.get(t.paid_by_user_id) ?? 'Sem nome')
				: 'Sem pagador'
		})),
		filteredTransactions: resolvedFiltered,
		recentTransactions: filtered.slice(0, 8),
		profiles: profilesData ?? [],
		categories: (categoriesData ?? []).filter((c) => !c.parent_id),
		filters,
		onboarding
	};
};

const insightsResponseSchema = z.object({
	insights: z.array(z.string().min(1)).min(1).max(6)
});

// Same per-user LLM budget as every other entry point (SECURITY.md).
async function insightsRefusal(month: string, userId: string) {
	if (!isIsoMonth(month)) {
		return fail(400, { success: false, message: 'Mês inválido' });
	}
	if (
		!(await checkPersistentRateLimit(supabaseAdmin, userId, LLM_RATE_LIMIT))
	) {
		return fail(429, { success: false, message: LLM_RATE_LIMIT_MESSAGE });
	}
	return null;
}

export const actions: Actions = {
	insights: async ({ request, locals: { supabase, safeGetSession } }) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const formData = await request.formData();
		const month = String(formData.get('month') ?? '').trim();
		const refused = await insightsRefusal(month, user.id);
		if (refused) return refused;

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId)
			return fail(400, {
				success: false,
				message: 'Usuário não pertence a um grupo'
			});

		const { transactions, categoryMap } = await loadDashboardRows(
			supabase,
			user.id,
			householdId
		);
		const visible = transactions.filter(countsTowardTotals);
		const monthRows = visible.filter((t) => rowMonth(t) === month);
		if (monthRows.length === 0) {
			return fail(400, {
				success: false,
				message: 'Sem transações neste mês para analisar.'
			});
		}

		const categoryMonthTotals = buildCategoryMonthTotals(visible, categoryMap);
		const savingsHistory = buildSavingsHistory(visible);
		const aboveNormal = buildAboveNormal(categoryMonthTotals, month);
		const fixedVsVariable = buildFixedVsVariable(visible, month);
		const forecast = buildInstallmentForecast(visible, month);
		const summary = summarize(monthRows, categoryMap);

		const newMerchants = findNewMerchants(visible, monthRows, month);

		const facts = {
			mes: month,
			investimentos: investmentFlowTotals(
				transactions.filter((row) => rowMonth(row) === month),
				categoryMap
			),
			despesas_liquidas_total: Math.round(summary.expenses),
			reembolsos_descontados: Math.round(summary.refunds),
			renda_do_trabalho_total: Math.round(summary.credits),
			taxa_poupanca_pct:
				summary.credits > 0
					? Math.round(
							((summary.credits - summary.expenses) / summary.credits) * 100
						)
					: null,
			historico_despesas: savingsHistory
				.slice(-6)
				.map((h) => ({ mes: h.month, despesas: Math.round(h.expenses) })),
			categorias_fora_do_normal: aboveNormal.map((a) => ({
				categoria: a.name,
				atual: Math.round(a.current),
				media_anterior: Math.round(a.baseline),
				variacao_pct: a.deltaPercent
			})),
			gastos_fixos: Math.round(fixedVsVariable.fixedTotal),
			gastos_variaveis: Math.round(fixedVsVariable.variableTotal),
			parcelas_comprometidas_proximos_meses: Math.round(
				forecast.totalCommitted
			),
			estabelecimentos_novos: newMerchants.map((m) => ({
				nome: m.name,
				total: Math.round(m.total)
			}))
		};

		const systemPrompt = `Você é um analista de finanças pessoais de uma família brasileira. Receberá agregados de um mês e deve responder APENAS com JSON no formato {"insights": ["...", "..."]}.

Regras:
- 3 a 5 insights curtos (1 frase cada), em português do Brasil, tom direto e concreto.
- Priorize o que é acionável: categorias fora do normal, assinaturas/estabelecimentos novos, ritmo vs meses anteriores, peso dos fixos e das parcelas.
- Cite valores em R$ arredondados e percentuais quando relevantes.
- A taxa de poupança usa só renda do trabalho; reembolsos já abatem as despesas.
- Aportes e resgates são movimentações patrimoniais, já excluídas de receitas e despesas. Aportes líquidos não são poupança adicional e podem vir de reservas antigas.
- Proventos (dividendos, juros, amortizações) não são renda do trabalho: aporte financiado por proventos é reinvestimento. Use investimentos.newCapital para falar de capital novo investido.
- Não invente dados que não estão nos agregados; não dê conselhos genéricos ("gaste menos").`;

		try {
			const response = await callLlm({
				messages: [
					{ role: 'system', content: systemPrompt },
					{ role: 'user', content: JSON.stringify(facts) }
				],
				temperature: 0.3,
				max_tokens: 700,
				json_mode: true
			});
			const raw = response.choices[0]?.message?.content ?? '{}';
			const parsed = JSON.parse(raw.replace(/```json\s*|\s*```/g, '').trim());
			const validated = insightsResponseSchema.safeParse(parsed);
			if (!validated.success) {
				return fail(500, {
					success: false,
					message: 'A IA não retornou insights válidos. Tente novamente.'
				});
			}
			return {
				success: true,
				insights: validated.data.insights,
				insightsMonth: month
			};
		} catch (error) {
			console.error('[dashboard] insights failed', error);
			return fail(500, {
				success: false,
				message:
					'Não foi possível gerar os insights agora. Verifique a configuração da IA.'
			});
		}
	}
};
