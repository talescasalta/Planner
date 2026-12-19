import type { TransactionsPageData } from '$lib/types/page-data';
import type { ClassificationSuggestion, Transaction } from '$lib/types/app';

type Filters = TransactionsPageData['filters'];
type Named = { id: string; name: string };
export interface Overrides {
	month?: string;
	sourceType?: string;
	account?: string;
	categoryId?: string;
	subcategoryId?: string;
	status?: string;
	direction?: string;
	flow?: string;
	profileId?: string;
	sort?: string;
	q?: string;
	page?: number;
}

const STATUS_LABELS: Record<string, string> = {
	needs_review: 'Revisar',
	confirmed: 'Confirmado',
	ignored: 'Ignorado'
};
const DIRECTION_LABELS: Record<string, string> = {
	in: 'Só receitas',
	out: 'Só despesas'
};
const FLOW_LABELS: Record<string, string> = {
	spending: 'Despesas e reembolsos',
	expense: 'Despesas',
	refund: 'Reembolsos',
	income: 'Receitas',
	contribution: 'Aportes',
	redemption: 'Resgates',
	investment_income: 'Proventos',
	transfer: 'Transferências'
};

// One removable chip per active filter; each link drops just that filter.
const isSet = (value: string | undefined) => !!value && value !== 'all';
const nameOf = (list: { id: string; name: string }[], id: string) =>
	list.find((item) => item.id === id)?.name ?? id;

export function activeFilterChips(
	filters: Filters,
	profiles: Named[],
	categories: Named[],
	href: (overrides: Overrides) => string
) {
	const specs: {
		key: string;
		on: boolean;
		label: string;
		clears: Overrides;
	}[] = [
		{
			key: 'source',
			on: isSet(filters.sourceType),
			label: sourceTypeText(filters.sourceType),
			clears: { sourceType: 'all' }
		},
		{
			key: 'account',
			on: isSet(filters.account),
			label:
				filters.account === '__none__'
					? 'Sem conta informada'
					: (filters.account ?? ''),
			clears: { account: 'all' }
		},
		{
			key: 'profile',
			on: !!filters.profileId,
			label: nameOf(profiles, filters.profileId),
			clears: { profileId: '' }
		},
		{
			key: 'category',
			on: !!filters.categoryId,
			label: nameOf(categories, filters.categoryId),
			clears: { categoryId: '', subcategoryId: '' }
		},
		{
			key: 'subcategory',
			on: !!filters.subcategoryId,
			label: nameOf(categories, filters.subcategoryId),
			clears: { subcategoryId: '' }
		},
		{
			key: 'status',
			on: isSet(filters.status),
			label: STATUS_LABELS[filters.status] ?? filters.status,
			clears: { status: 'all' }
		},
		{
			key: 'direction',
			on: isSet(filters.direction),
			label: DIRECTION_LABELS[filters.direction] ?? filters.direction,
			clears: { direction: 'all' }
		},
		{
			key: 'flow',
			on: isSet(filters.flow),
			label: FLOW_LABELS[filters.flow] ?? filters.flow,
			clears: { flow: 'all' }
		}
	];
	return specs
		.filter((spec) => spec.on)
		.map(({ key, label, clears }) => ({
			key,
			label,
			href: href({ ...clears, page: 0 })
		}));
}
function setQueryParam(
	params: URLSearchParams,
	key: string,
	value: string,
	ignored = ''
) {
	if (value && value !== ignored) params.set(key, value);
}

export function transactionsHref(
	selectedMonth: string,
	filters: Filters,
	page: number,
	overrides: Overrides = {}
) {
	const params = new URLSearchParams();
	// Whatever the caller does not name keeps the current view's value.
	const view = {
		month: selectedMonth,
		sourceType: filters.sourceType,
		account: filters.account,
		categoryId: filters.categoryId,
		subcategoryId: filters.subcategoryId,
		status: filters.status,
		direction: filters.direction,
		flow: filters.flow,
		profileId: filters.profileId,
		sort: filters.sort,
		q: filters.q ?? '',
		page,
		...overrides
	};

	setQueryParam(params, 'month', view.month);
	setQueryParam(params, 'source_type', view.sourceType, 'all');
	setQueryParam(params, 'account', view.account, 'all');
	setQueryParam(params, 'profile_id', view.profileId);
	setQueryParam(params, 'category_id', view.categoryId);
	setQueryParam(params, 'subcategory_id', view.subcategoryId);
	setQueryParam(params, 'status', view.status, 'all');
	setQueryParam(params, 'direction', view.direction, 'all');
	setQueryParam(params, 'flow', view.flow, 'all');
	setQueryParam(params, 'sort', view.sort);
	setQueryParam(params, 'q', view.q);
	if (view.page > 0) params.set('page', String(view.page));

	const query = params.toString();
	return `/app/transactions${query ? `?${query}` : ''}`;
}

export function activeFilterCount(filters: Filters) {
	const selectors = [
		filters.sourceType,
		filters.account,
		filters.status,
		filters.direction,
		filters.flow
	];
	const pickers = [
		filters.profileId,
		filters.categoryId,
		filters.subcategoryId
	];
	return (
		selectors.filter((value) => value && value !== 'all').length +
		pickers.filter(Boolean).length
	);
}

export function hasActiveFilters(filters: Filters) {
	return activeFilterCount(filters) > 0;
}

export function filtersButtonLabel(filters: Filters) {
	const count = activeFilterCount(filters);
	return count > 0 ? `Filtros (${count})` : 'Filtros';
}

export function sourceTypeText(value: string | null | undefined) {
	if (value === 'credit_card') return 'Fatura de cartão';
	if (value === 'bank_account') return 'Conta corrente';
	if (value === 'vale_alimentacao') return 'Vale alimentação';
	if (value === 'vale_refeicao') return 'Vale refeição';
	return 'Sem origem definida';
}

function duplicateNote(
	tx: Transaction,
	suggestion: ClassificationSuggestion
): string | null {
	if (
		tx.review_status !== 'ignored' ||
		!('duplicate_description' in suggestion)
	) {
		return null;
	}
	return `Possível duplicata de "${suggestion.duplicate_description}" (${suggestion.duplicate_date})`;
}

function transferPairNote(
	tx: Transaction,
	suggestion: ClassificationSuggestion
): string | null {
	if (
		tx.review_status !== 'needs_review' ||
		!('pair_description' in suggestion)
	) {
		return null;
	}
	const account = suggestion.pair_account
		? ` em ${suggestion.pair_account}`
		: '';
	return `Parece transferência entre contas (par: "${suggestion.pair_description}"${account})`;
}

// Why an import or a classification left a row ignored or in review: a
// repeat of another source, one side of a transfer between the household's
// own accounts, or the proceeds of an investment redemption.
export function reviewNote(tx: Transaction): string | null {
	const suggestion = tx.classification_suggestion;
	if (!suggestion || !('reason_code' in suggestion)) return null;
	switch (suggestion.reason_code) {
		case 'possible_duplicate':
			return duplicateNote(tx, suggestion);
		case 'transfer_pair':
			return transferPairNote(tx, suggestion);
		case 'b3_redemption_nearby':
			return tx.review_status === 'needs_review'
				? 'Parece resgate de investimento: há um resgate na B3 nos últimos dias'
				: null;
		default:
			return null;
	}
}

export function suggestionLabel(tx: Transaction): string | null {
	if (tx.classification_display_source !== 'suggestion') return null;
	const category = tx.category_display_name ?? '';
	const subcategory = tx.subcategory_display_name;
	return subcategory ? `${category} · ${subcategory}` : category;
}
