import Papa from 'papaparse';

export type CsvSourceType =
	'credit_card' | 'bank_account' | 'vale_alimentacao' | 'vale_refeicao';

export interface CsvColumnMapping {
	dateColumn: string;
	descriptionColumn: string;
	amountColumn: string;
	identifierColumn?: string;
	currency?: string;
}

export interface ParseOptions {
	sourceType?: CsvSourceType;
}

export interface ParsedRow {
	date: string;
	description: string;
	amount: number;
	currency: string;
	clean_description: string;
	external_id?: string;
	installment_number?: number;
	installment_total?: number;
	installment_group_key?: string;
}

const DATE_CANDIDATES = [
	'date',
	'data',
	'data lançamento',
	'data lancamento',
	'dt',
	'fecha'
];
const DESCRIPTION_CANDIDATES = [
	'title',
	'description',
	'descrição',
	'descricao',
	'historico',
	'histórico',
	'lançamento',
	'lancamento',
	'estabelecimento',
	'memo'
];
const AMOUNT_CANDIDATES = [
	'amount',
	'valor',
	'valor r$',
	'valor (r$)',
	'value',
	'montante',
	'quantia'
];
const IDENTIFIER_CANDIDATES = [
	'identificador',
	'id',
	'identifier',
	'transaction id',
	'id transação',
	'id transacao'
];

function pickColumn(headers: string[], candidates: string[]): string | null {
	const lowerHeaders = headers.map((h) => h.toLowerCase().trim());
	for (const c of candidates) {
		const idx = lowerHeaders.indexOf(c);
		if (idx >= 0) return headers[idx];
	}
	return null;
}

export const WISE_STATEMENT_REFUSAL_MESSAGE =
	'Este é um extrato da Wise. Ele não entra em Transações: importe-o em Investimentos → Exterior. Um bônus ou outra receita em dólar entra como lançamento manual, já convertido para reais.';
export const FOREIGN_CURRENCY_REFUSAL_MESSAGE =
	'Este extrato tem valores em outra moeda e as transações só aceitam reais. Importe o extrato da conta em reais ou lance o valor já convertido.';
export const ZIP_REFUSAL_MESSAGE =
	'Arquivos .zip não entram em Transações. Se for o extrato da Wise, importe-o em Investimentos → Exterior.';

const CURRENCY_CANDIDATES = ['currency', 'moeda'];

// A CSV the column mapping would otherwise read as a statement in reais, though
// it is not one: the Wise statement has Date, Description and Amount columns
// and its amounts are in the currency of the balance (USD, EUR…). Imported as
// is, US$ 8.000 turns into R$ 8.000 under a Brazilian account.
export function importRefusalReason(buffer: Buffer): string | null {
	if (buffer[0] === 0x50 && buffer[1] === 0x4b) return ZIP_REFUSAL_MESSAGE;
	const result = Papa.parse<Record<string, string>>(
		buffer.toString('utf-8').replace(/^\uFEFF/, ''),
		{ header: true, skipEmptyLines: true }
	);
	const headers = result.meta.fields ?? [];
	if (headers.some((h) => h.trim().toLowerCase() === 'transferwise id')) {
		return WISE_STATEMENT_REFUSAL_MESSAGE;
	}
	const currencyColumn = pickColumn(headers, CURRENCY_CANDIDATES);
	if (!currencyColumn) return null;
	const foreign = result.data.some((record) => {
		const currency = record[currencyColumn]?.trim().toUpperCase();
		return Boolean(currency) && currency !== 'BRL' && currency !== 'R$';
	});
	return foreign ? FOREIGN_CURRENCY_REFUSAL_MESSAGE : null;
}

export function detectMapping(buffer: Buffer): CsvColumnMapping | null {
	const csvString = buffer.toString('utf-8');
	const result = Papa.parse<Record<string, string>>(csvString, {
		header: true,
		skipEmptyLines: true,
		preview: 1
	});
	const headers = result.meta.fields ?? [];
	const dateColumn = pickColumn(headers, DATE_CANDIDATES);
	const descriptionColumn = pickColumn(headers, DESCRIPTION_CANDIDATES);
	const amountColumn = pickColumn(headers, AMOUNT_CANDIDATES);
	if (!dateColumn || !descriptionColumn || !amountColumn) return null;
	const identifierColumn =
		pickColumn(headers, IDENTIFIER_CANDIDATES) ?? undefined;
	return {
		dateColumn,
		descriptionColumn,
		amountColumn,
		identifierColumn,
		currency: 'BRL'
	};
}

export function parseCsvBuffer(
	buffer: Buffer,
	mapping: CsvColumnMapping,
	options: ParseOptions = {}
): ParsedRow[] {
	const csvString = buffer.toString('utf-8');
	const parseResult = Papa.parse<Record<string, string>>(csvString, {
		header: true,
		skipEmptyLines: true,
		dynamicTyping: false
	});

	const sourceType: CsvSourceType = options.sourceType ?? 'bank_account';
	const rows: ParsedRow[] = [];
	for (const record of parseResult.data) {
		const row = parseCsvRecord(record, mapping, sourceType);
		if (row) rows.push(row);
	}

	return removeNeutralizedStatementPairs(rows);
}

function parseCsvRecord(
	record: Record<string, string>,
	mapping: CsvColumnMapping,
	sourceType: CsvSourceType
): ParsedRow | null {
	const { rawDate, rawDescription, rawAmount, rawIdentifier } = readCsvRecord(
		record,
		mapping
	);
	if (!rawDate || !rawDescription || rawAmount === undefined) return null;

	const parsedAmount = parseAmount(rawAmount);
	if (Number.isNaN(parsedAmount)) return null;
	if (shouldSkipCardPayment(sourceType, parsedAmount, rawDescription))
		return null;

	const date = normalizeDate(rawDate);
	if (!date) return null;

	const amount = sourceType === 'bank_account' ? parsedAmount : -parsedAmount;
	const clean = cleanDescription(rawDescription);
	const installment = parseInstallment(rawDescription);
	return {
		date,
		description: rawDescription,
		amount,
		currency: mapping.currency ?? 'BRL',
		clean_description: clean,
		external_id: nonEmptyValue(rawIdentifier),
		installment_number: installment?.number,
		installment_total: installment?.total,
		installment_group_key: installment
			? installmentGroupKey(clean, amount, installment.total)
			: undefined
	};
}

function shouldSkipCardPayment(
	sourceType: CsvSourceType,
	amount: number,
	description: string
) {
	return (
		sourceType === 'credit_card' &&
		amount < 0 &&
		isCreditCardPayment(description)
	);
}

function nonEmptyValue(value: string | undefined) {
	return value || undefined;
}

function readCsvRecord(
	record: Record<string, string>,
	mapping: CsvColumnMapping
) {
	return {
		rawDate: record[mapping.dateColumn]?.trim(),
		rawDescription: record[mapping.descriptionColumn]?.trim(),
		rawAmount: record[mapping.amountColumn]?.trim(),
		rawIdentifier: mapping.identifierColumn
			? record[mapping.identifierColumn]?.trim()
			: undefined
	};
}

function normalizeDate(raw: string): string | null {
	const trimmed = raw.trim();
	// Try yyyy-mm-dd first
	if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
	// Try dd/mm/yyyy or dd-mm-yyyy
	const parts = trimmed.split(/[/-]/);
	if (parts.length === 3) {
		const [d, m, y] = parts;
		if (y.length !== 4) return null;
		return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
	}
	return null;
}

export function parseAmount(raw: string): number {
	const value = raw
		.trim()
		.replace(/\s/g, '')
		.replace(/^R\$/i, '')
		.replace(/[^\d,.-]/g, '');
	if (!value) return Number.NaN;

	const lastComma = value.lastIndexOf(',');
	const lastDot = value.lastIndexOf('.');
	if (lastComma >= 0 && lastDot >= 0) {
		const decimalSeparator = lastComma > lastDot ? ',' : '.';
		const thousandsSeparator = decimalSeparator === ',' ? '.' : ',';
		return Number(
			value.replaceAll(thousandsSeparator, '').replace(decimalSeparator, '.')
		);
	}
	if (lastComma >= 0) {
		return Number(value.replaceAll('.', '').replace(',', '.'));
	}
	return Number(value.replaceAll(',', ''));
}

function isCreditCardPayment(description: string): boolean {
	return /\bpag(amento|to)\b/i.test(description);
}

export function cleanDescription(desc: string): string {
	const compact = desc
		.replace(/\s+/g, ' ')
		.replace(/^IOF de /i, '')
		.replace(/^IOF de volta de /i, '')
		.trim();

	const pixMatch = compact.match(
		/^Transferência (enviada|recebida|Recebida) pelo Pix - ([^-]+?)(?: - |$)/i
	);
	if (pixMatch) {
		const direction = normalizeToken(pixMatch[1]).startsWith('RECEBIDA')
			? 'PIX RECEBIDO'
			: 'PIX ENVIADO';
		return `${direction} - ${normalizePartyName(pixMatch[2])}`;
	}

	const transferMatch = compact.match(
		/^Transferência (Recebida|Enviada) - ([^-]+?)(?: - |$)/i
	);
	if (transferMatch) {
		const direction = normalizeToken(transferMatch[1]).startsWith('RECEBIDA')
			? 'TRANSFERENCIA RECEBIDA'
			: 'TRANSFERENCIA ENVIADA';
		return `${direction} - ${normalizePartyName(transferMatch[2])}`;
	}

	const boletoMatch = compact.match(/^Pagamento de boleto efetuado - (.+)$/i);
	if (boletoMatch) return `BOLETO - ${normalizePartyName(boletoMatch[1])}`;

	const debitMatch = compact.match(/^Compra no débito - (.+)$/i);
	if (debitMatch) return `DEBITO - ${normalizePartyName(debitMatch[1])}`;

	return normalizePartyName(compact);
}

export function buildDuplicateKey(row: ParsedRow): string {
	return buildImportDedupKey(row);
}

// The reference month is when the spending happened — the question the app is
// actually asked, and the convention personal finance products share.
//
// A bank or benefit-card row belongs to the month of its own date. Deriving
// that from the row rather than from the upload keeps a transaction in the
// same month no matter which 60-day statement window carried it, which is what
// makes the import dedup stable across overlaps.
//
// A credit card invoice stays whole and keeps the month picked at import,
// which is the month the invoice CLOSES. An invoice closing on the 26th is
// almost entirely that month's spending; labelling it by the due date instead
// would push the card a month ahead of the statement it should sit beside.
const STATEMENT_SOURCE_TYPES = new Set<CsvSourceType>([
	'bank_account',
	'vale_alimentacao',
	'vale_refeicao'
]);

const ISO_MONTH = /^(\d{4})-(\d{2})$/;

export function resolveReferenceMonth(
	sourceType: CsvSourceType,
	date: string,
	invoiceMonth: string
): string {
	if (!STATEMENT_SOURCE_TYPES.has(sourceType)) return invoiceMonth;
	const match = ISO_MONTH.exec(date.slice(0, 7));
	// A row whose date failed to parse would otherwise land in a nonsense
	// month; fall back to the month the user chose.
	if (!match) return invoiceMonth;
	const month = Number(match[2]);
	if (month < 1 || month > 12) return invoiceMonth;
	return date.slice(0, 7);
}

// The closing month of a credit card invoice, read from the invoice rather
// than typed. The newest purchase in the file falls on or just before the
// closing date, so the file already says which month it belongs to.
//
// Asking the person instead invites the answer the card itself suggests: on
// the 3rd of September, the invoice that just arrived feels like September
// even though it closed on 26/08.
export function invoiceClosingMonth(
	sourceType: CsvSourceType,
	rows: Pick<ParsedRow, 'date'>[],
	fallback: string
): string {
	if (sourceType !== 'credit_card') return fallback;
	const newest = rows.reduce<string | null>(
		(latest, row) =>
			ISO_DATE.test(row.date) && (!latest || row.date > latest)
				? row.date
				: latest,
		null
	);
	return newest ? newest.slice(0, 7) : fallback;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function buildImportDedupKey(
	row: Pick<ParsedRow, 'date' | 'clean_description' | 'amount' | 'currency'>
): string {
	const cleanDescription = row.clean_description
		.trim()
		.replace(/\s+/g, ' ')
		.toUpperCase();
	return `${row.date}|${cleanDescription}|${row.amount.toFixed(2)}|${row.currency || 'BRL'}`;
}

// Two genuinely identical rows in one statement (two equal rides on the same
// day) must both survive the unique (household, month, key) index, so repeats
// get a "|#n" suffix. The first occurrence keeps the bare key, which keeps
// every key already stored valid and re-importing an overlapping range
// idempotent.
export function assignImportDedupKeys<T extends ParsedRow>(
	rows: T[]
): Array<T & { dedup_key: string }> {
	const seen = new Map<string, number>();
	return rows.map((row) => {
		const base = buildImportDedupKey(row);
		const occurrence = (seen.get(base) ?? 0) + 1;
		seen.set(base, occurrence);
		return {
			...row,
			dedup_key: occurrence === 1 ? base : `${base}|#${occurrence}`
		};
	});
}

// Credit card statements mark installments as "k/n" (installment k of n),
// often prefixed with "Parcela"/"Parc". We only trust a bare trailing "k/n"
// when it is at the very end of the description; a "Parcela"/"de" keyword may
// appear anywhere. Totals are capped at 72 and k must be within 1..n so that
// dates ("12/06") and fractions are not mistaken for installments.
const INSTALLMENT_PATTERNS: RegExp[] = [
	/\bparc(?:ela)?\.?\s*(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})\b/i,
	/(?:^|[\s-])(\d{1,2})\s*\/\s*(\d{1,2})\s*$/,
	/(?:^|[\s-])(\d{1,2})\s+de\s+(\d{1,2})\s*$/i
];

export function parseInstallment(
	description: string
): { number: number; total: number } | null {
	const text = description.normalize('NFD').replace(/\p{Diacritic}/gu, '');
	for (const re of INSTALLMENT_PATTERNS) {
		const match = text.match(re);
		if (!match) continue;
		const number = Number(match[1]);
		const total = Number(match[2]);
		if (!Number.isInteger(number) || !Number.isInteger(total)) continue;
		if (total < 2 || total > 72) continue;
		if (number < 1 || number > total) continue;
		return { number, total };
	}
	return null;
}

// Strips the "k/n" installment marker so text derived from one installment
// also matches the sibling rows of the following months.
export function stripInstallmentMarker(value: string): string {
	return value
		.replace(/\bPARC(?:ELA)?\.?\s*\d{1,2}\s*(?:\/|DE)\s*\d{1,2}\b/gi, '')
		.replace(/(?:^|[\s-])\d{1,2}\s*\/\s*\d{1,2}\s*$/g, '')
		.replace(/(?:^|[\s-])\d{1,2}\s+DE\s+\d{1,2}\s*$/gi, '')
		.replace(/\s*-\s*$/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

// Ties installments of the same purchase together across statements. The clean
// description has the "k/n" marker stripped so every month lands on the same
// key; the per-installment amount and total keep unrelated purchases apart.
export function installmentGroupKey(
	cleanDescription: string,
	amount: number,
	total: number
): string {
	const base = stripInstallmentMarker(
		cleanDescription
			.normalize('NFD')
			.replace(/\p{Diacritic}/gu, '')
			.toUpperCase()
	);
	return `${base}|${total}|${Math.abs(amount).toFixed(2)}`;
}

function normalizePartyName(value: string): string {
	return normalizeToken(value)
		.replace(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g, '')
		.replace(/[•*.]{2,}\.?\d{3}\.\d{3}-[•*\d]{2}/g, '')
		.replace(/\b(AG[EÊ]NCIA|AG)\s*:?\s*[\d-]+\b/g, '')
		.replace(/\bCONTA\s*:?\s*[\d.-]+\b/g, '')
		.replace(/\b[A-Z ]+\s+S\.A\.\s*\(\d{4}\)/g, '')
		.replace(/\b[A-Z ]+\s+IP\s*(LTDA\.)?\s*\(\d{4}\)/g, '')
		.replace(/\bBCO\s+[A-Z ]+\s+S\.A\.\s*\(\d{4}\)/g, '')
		.replace(/\bNU PAGAMENTOS\s+-?\s*IP\s*\(\d{4}\)/g, '')
		.replace(/\s+-\s*$/g, '')
		.replace(/(?:\s+-\s*){2,}/g, ' - ')
		.replace(/\s+/g, ' ')
		.trim();
}

function normalizeToken(value: string): string {
	return value
		.normalize('NFD')
		.replace(/\p{Diacritic}/gu, '')
		.replace(/\s+/g, ' ')
		.trim()
		.toUpperCase();
}

function removeNeutralizedStatementPairs(rows: ParsedRow[]): ParsedRow[] {
	const indexesToSkip = new Set<number>();
	const groups = new Map<string, Array<{ row: ParsedRow; index: number }>>();

	rows.forEach((row, index) => {
		if (!row.external_id || row.amount === 0) return;
		const key = [
			row.external_id,
			row.date,
			row.clean_description,
			Math.abs(row.amount).toFixed(2),
			row.currency || 'BRL'
		].join('|');
		const group = groups.get(key) ?? [];
		group.push({ row, index });
		groups.set(key, group);
	});

	for (const group of groups.values()) {
		const total = group.reduce((sum, item) => sum + item.row.amount, 0);
		const hasPositive = group.some((item) => item.row.amount > 0);
		const hasNegative = group.some((item) => item.row.amount < 0);
		if (hasPositive && hasNegative && Math.abs(total) < 0.005) {
			for (const item of group) indexesToSkip.add(item.index);
		}
	}

	return rows.filter((_, index) => !indexesToSkip.has(index));
}
