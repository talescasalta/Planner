import type { PageServerLoad, Actions } from './$types';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/types/database';
import {
	assignImportDedupKeys,
	detectMapping,
	importRefusalReason,
	invoiceClosingMonth,
	resolveReferenceMonth,
	type CsvSourceType,
	type ParsedRow
} from '$lib/server/csv-parser';

type KeyedRow = ParsedRow & {
	dedup_key: string;
	/** The stored transaction this row seems to repeat from another source. */
	duplicate_of?: ExistingTransaction;
};
import { resolveImportMapping } from '$lib/server/import-mapping';
import { checkPersistentRateLimit } from '$lib/server/rate-limit';
import {
	LLM_RATE_LIMIT,
	LLM_RATE_LIMIT_MESSAGE,
	MAX_PDF_TEXT_CHARS,
	MAX_PROMPT_TEXT_CHARS,
	UPLOAD_TOO_LARGE_MESSAGE,
	isIsoMonth,
	uploadTooLarge
} from '$lib/server/request-guards';
import {
	detectImageMimeType,
	extractRowsFromImage,
	extractRowsFromText,
	extractTextFromPdf,
	isPdf
} from '$lib/server/import-extract';
import {
	signPreview,
	verifyPreview,
	type PreviewPayload
} from '$lib/server/import-preview-token';
import {
	loadAccountNames,
	loadCoverage,
	normalizeAccountName
} from '$lib/server/accounts';
import {
	isIsoDate,
	planImport,
	shiftIsoDate,
	type ExistingTransaction
} from '$lib/server/import-duplicates';
import { suggestTransferPairs } from '$lib/server/transfer-pairs';
import { selectAllStrict } from '$lib/server/supabase-paging';

function readSourceType(formData: FormData): CsvSourceType {
	const raw = formData.get('source_type');
	if (
		raw === 'credit_card' ||
		raw === 'vale_alimentacao' ||
		raw === 'vale_refeicao'
	)
		return raw;
	return 'bank_account';
}

// An upload the import turns down (too large, a Wise statement, a CSV in
// another currency); its message goes back to the person as is.
class ImportRefusedError extends Error {}

function refuseUnsupportedStatement(buffer: Buffer) {
	const reason = importRefusalReason(buffer);
	if (reason) throw new ImportRefusedError(reason);
}

const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const EMPTY_ROWS_MESSAGE =
	'Não foi possível identificar transações no conteúdo enviado. Verifique se o arquivo, print ou texto colado mostra data, descrição e valor.';

// Scanned statements have a PDF wrapper but no text layer, so extraction comes
// back empty or with a few stray characters from the page furniture.
const MIN_PDF_TEXT_LENGTH = 100;

const SCANNED_PDF_MESSAGE =
	'O PDF enviado não contém texto selecionável (provavelmente é digitalizado). Envie um print da tela ou cole o conteúdo do extrato.';

const PDF_TOO_LONG_NOTE =
	'O PDF é muito longo: só o início foi lido. Envie o extrato em períodos menores para importar o restante.';

const UNREADABLE_PDF_MESSAGE =
	'Não foi possível ler o PDF enviado. Verifique se o arquivo não está protegido por senha ou corrompido.';

interface ExtractedImportInput {
	rows: ParsedRow[];
	sourceType: CsvSourceType;
	mappingSource: 'deterministic' | 'llm' | 'vision';
	confidence: number;
	notes?: string;
	sourceName: string;
}

interface ResolvedImportInput extends ExtractedImportInput {
	accountName: string;
}

const NO_IMPORT_INPUT_MESSAGE =
	'Envie um arquivo CSV, uma imagem (print) ou cole o conteúdo da fatura.';

const ACCOUNT_REQUIRED_MESSAGE =
	'Informe de qual conta é este extrato (ex.: Itaú conta, Nubank cartão).';

function pastedImportText(formData: FormData) {
	return (formData.get('pasted_text')?.toString() ?? '').trim();
}

function resolvedFromPreview(payload: PreviewPayload): ExtractedImportInput {
	return {
		rows: payload.rows,
		sourceType: payload.sourceType,
		mappingSource: 'llm',
		confidence: 1,
		sourceName: payload.sourceName
	};
}

// The preview already extracted these rows (and paid for the AI call), so the
// confirm step writes exactly what was reviewed. A missing, expired or foreign
// token (page reloaded, rows too large for a token, another user or group)
// falls back to extracting the upload again.
async function resolveConfirmInput(
	formData: FormData,
	referenceMonth: string,
	userId: string,
	householdId: string
): Promise<{ error: string } | { resolved: ResolvedImportInput }> {
	const previewed = verifyPreview(
		formData.get('preview_token')?.toString() ?? ''
	);
	const reviewed =
		previewed?.userId === userId && previewed.householdId === householdId
			? previewed
			: null;
	const extracted = reviewed
		? resolvedFromPreview(reviewed)
		: await resolveImportInput(formData, referenceMonth);
	if (!extracted) return { error: NO_IMPORT_INPUT_MESSAGE };
	if (extracted.rows.length === 0) {
		return { error: emptyImportRowsMessage(extracted) };
	}
	const accountName =
		reviewed?.accountName ?? normalizeAccountName(formData.get('account_name'));
	if (!accountName) return { error: ACCOUNT_REQUIRED_MESSAGE };
	return { resolved: { ...extracted, accountName } };
}

function emptyImportRowsMessage(resolved: ExtractedImportInput) {
	return resolved.notes || EMPTY_ROWS_MESSAGE;
}

function pdfImportFailure(
	sourceType: CsvSourceType,
	sourceName: string,
	notes: string
): ExtractedImportInput {
	return {
		rows: [],
		sourceType,
		mappingSource: 'llm',
		confidence: 0,
		notes,
		sourceName
	};
}

async function resolvePdfImport(
	buffer: Buffer,
	sourceType: CsvSourceType,
	referenceMonth: string,
	sourceName: string
): Promise<ExtractedImportInput> {
	const extracted = await extractTextFromPdf(buffer);
	if (!extracted) {
		return pdfImportFailure(sourceType, sourceName, UNREADABLE_PDF_MESSAGE);
	}
	if (extracted.text.length < MIN_PDF_TEXT_LENGTH) {
		return pdfImportFailure(sourceType, sourceName, SCANNED_PDF_MESSAGE);
	}
	const oversized = extracted.text.length > MAX_PDF_TEXT_CHARS;
	const extraction = await extractRowsFromText(
		oversized ? extracted.text.slice(0, MAX_PDF_TEXT_CHARS) : extracted.text,
		sourceType,
		referenceMonth
	);
	return {
		rows: extraction.rows,
		sourceType,
		mappingSource: 'llm',
		confidence: oversized
			? Math.min(extraction.confidence, 0.6)
			: extraction.confidence,
		notes: [extraction.notes, oversized ? PDF_TOO_LONG_NOTE : undefined]
			.filter(Boolean)
			.join(' · '),
		sourceName
	};
}

async function resolveImageImport(
	buffer: Buffer,
	detectedImageMimeType: ReturnType<typeof detectImageMimeType>,
	sourceType: CsvSourceType,
	referenceMonth: string,
	fileName: string
): Promise<ExtractedImportInput> {
	if (!detectedImageMimeType) {
		return {
			rows: [],
			sourceType,
			mappingSource: 'vision',
			confidence: 0,
			notes:
				'A imagem enviada não está em um formato suportado. Envie PNG, JPEG ou WebP.',
			sourceName: fileName || 'imagem'
		};
	}
	const extraction = await extractRowsFromImage(
		buffer,
		detectedImageMimeType,
		sourceType,
		referenceMonth
	);
	return {
		rows: extraction.rows,
		sourceType,
		mappingSource: 'vision',
		confidence: extraction.confidence,
		notes: extraction.notes,
		sourceName: fileName || 'print-colado.png'
	};
}

// Statements arrive as PDF (Itaú and most banks), as a screenshot, or as a CSV
// export; each goes to the extractor that can read it.
async function resolveFileImport(
	file: File,
	sourceType: CsvSourceType,
	referenceMonth: string
): Promise<ExtractedImportInput> {
	const buffer = Buffer.from(await file.arrayBuffer());
	if (isPdf(buffer)) {
		return resolvePdfImport(
			buffer,
			sourceType,
			referenceMonth,
			file.name || 'extrato.pdf'
		);
	}
	const detectedImageMimeType = detectImageMimeType(buffer);
	if (IMAGE_MIME_TYPES.has(file.type) || detectedImageMimeType) {
		return resolveImageImport(
			buffer,
			detectedImageMimeType,
			sourceType,
			referenceMonth,
			file.name
		);
	}
	refuseUnsupportedStatement(buffer);
	const resolved = await resolveImportMapping(buffer, sourceType);
	return {
		rows: resolved.rows,
		sourceType: resolved.sourceType,
		mappingSource: resolved.mappingSource,
		confidence: resolved.confidence,
		notes: resolved.notes,
		sourceName: file.name
	};
}

// Accepts a CSV file, a PDF statement, a statement screenshot or pasted text
// and normalizes everything into parsed transaction rows.
async function resolveImportInput(
	formData: FormData,
	referenceMonth: string
): Promise<ExtractedImportInput | null> {
	const sourceType = readSourceType(formData);
	const file = formData.get('file') as File | null;
	const pastedText = pastedImportText(formData)?.slice(
		0,
		MAX_PROMPT_TEXT_CHARS
	);

	if (file && file.size > 0) {
		if (uploadTooLarge(file))
			throw new ImportRefusedError(UPLOAD_TOO_LARGE_MESSAGE);
		return resolveFileImport(file, sourceType, referenceMonth);
	}

	if (pastedText) {
		const buffer = Buffer.from(pastedText, 'utf-8');
		// Pasted CSVs (with recognizable headers) go through the regular column
		// mapping; anything else (text copied from an app or site) goes to LLM
		// extraction.
		if (detectMapping(buffer)) {
			refuseUnsupportedStatement(buffer);
			const resolved = await resolveImportMapping(buffer, sourceType);
			if (resolved.rows.length > 0) {
				return {
					rows: resolved.rows,
					sourceType: resolved.sourceType,
					mappingSource: resolved.mappingSource,
					confidence: resolved.confidence,
					notes: resolved.notes,
					sourceName: 'texto-colado.csv'
				};
			}
		}
		const extraction = await extractRowsFromText(
			pastedText,
			sourceType,
			referenceMonth
		);
		return {
			rows: extraction.rows,
			sourceType,
			mappingSource: 'llm',
			confidence: extraction.confidence,
			notes: extraction.notes,
			sourceName: 'texto-colado.txt'
		};
	}

	return null;
}
import { getUserHouseholdId, getHouseholdMembers } from '$lib/server/household';
import { classifyTransactions } from '$lib/server/classifier';
import { supabaseAdmin } from '$lib/server/supabase';
import { INTERNAL_ERROR_MESSAGE, logInternalError } from '$lib/server/errors';
import { isHouseholdAdmin } from '$lib/server/access';
import { fail, redirect } from '@sveltejs/kit';

// The stored rows around the dates of the import: exact repeats are found by
// their key and rows another source already recorded by amount, account and a
// date within a day, so the range is widened by one day on each side.
async function loadExistingForRange(
	supabase: SupabaseClient<Database>,
	householdId: string,
	rows: KeyedRow[]
): Promise<ExistingTransaction[]> {
	const dates = rows
		.map((row) => row.date)
		.filter(isIsoDate)
		.sort();
	if (dates.length === 0) return [];
	const from = shiftIsoDate(dates[0], -1);
	const to = shiftIsoDate(dates[dates.length - 1], 1);
	return selectAllStrict<ExistingTransaction>(
		'transações já importadas',
		(start, end) =>
			supabase
				.from('transactions')
				.select(
					'id, date, amount, description, clean_description, source_name, source_type, import_dedup_key, review_status'
				)
				.eq('household_id', householdId)
				.gte('date', from)
				.lte('date', to)
				.order('id', { ascending: true })
				.range(start, end)
	);
}

async function markImportFailed(importId: string, message: string) {
	console.error('[imports/confirm]', message);
	await supabaseAdmin
		.from('transaction_imports')
		.update({ status: 'failed' })
		.eq('id', importId);
}

type InsertedTransaction = {
	id: string;
	amount: number;
	date: string;
	description: string;
	clean_description: string | null;
};

// A row another source already recorded is kept, but out of the totals and
// marked, so nothing is lost and one click brings it back.
function importStatusFields(row: KeyedRow) {
	if (!row.duplicate_of) {
		return {
			classification_method: 'imported',
			review_status: 'needs_review',
			classification_suggestion: null
		};
	}
	return {
		classification_method: 'system',
		review_status: 'ignored',
		classification_suggestion: {
			type: 'ignored',
			ignored_reason: 'possible_duplicate',
			reason_code: 'possible_duplicate',
			duplicate_of: row.duplicate_of.id,
			duplicate_description: row.duplicate_of.description,
			duplicate_date: row.duplicate_of.date
		}
	};
}

function buildTransactionInserts(
	rows: KeyedRow[],
	householdId: string,
	userId: string,
	sourceType: CsvSourceType,
	referenceMonth: string,
	accountName: string
) {
	// Derived here rather than trusted from the form, so the month written is
	// the one the file supports no matter what the confirm posted.
	const month = invoiceClosingMonth(sourceType, rows, referenceMonth);
	return rows.map((row) => ({
		household_id: householdId,
		date: row.date,
		description: row.description,
		clean_description: row.clean_description,
		amount: row.amount,
		currency: row.currency,
		source_type: sourceType,
		source_name: accountName,
		reference_month: resolveReferenceMonth(sourceType, row.date, month),
		import_dedup_key: row.dedup_key,
		installment_number: row.installment_number ?? null,
		installment_total: row.installment_total ?? null,
		installment_group_key: row.installment_group_key ?? null,
		...importStatusFields(row),
		created_by_user_id: userId
	}));
}

async function persistImportTransactions(
	rows: KeyedRow[],
	householdId: string,
	userId: string,
	sourceType: CsvSourceType,
	referenceMonth: string,
	accountName: string
): Promise<
	{ insertedTransactions: InsertedTransaction[] } | { errorMessage: string }
> {
	const inserts = buildTransactionInserts(
		rows,
		householdId,
		userId,
		sourceType,
		referenceMonth,
		accountName
	);
	const { data, error } = await supabaseAdmin
		.from('transactions')
		.upsert(inserts, {
			onConflict: 'household_id,reference_month,import_dedup_key',
			ignoreDuplicates: true
		})
		.select('id, amount, date, description, clean_description');
	if (error) return { errorMessage: error.message };
	if (!data) {
		return {
			errorMessage:
				'A importação não conseguiu confirmar as transações gravadas. Tente novamente.'
		};
	}
	return { insertedTransactions: data };
}

async function grantImportedTransactionAccess(
	transactions: InsertedTransaction[],
	userId: string
): Promise<string | null> {
	if (transactions.length === 0) return null;
	const { error } = await supabaseAdmin.from('transaction_access').insert(
		transactions.map((transaction) => ({
			transaction_id: transaction.id,
			user_id: userId,
			can_read: true,
			can_edit: true
		}))
	);
	return error?.message ?? null;
}

async function verifyImportedTransactions(
	transactionIds: string[],
	householdId: string
): Promise<boolean> {
	if (transactionIds.length === 0) return true;
	const { count, error } = await supabaseAdmin
		.from('transactions')
		.select('id', { count: 'exact', head: true })
		.in('id', transactionIds)
		.eq('household_id', householdId);
	return !error && count === transactionIds.length;
}

async function importAndClassifyRows(
	rows: KeyedRow[],
	householdId: string,
	userId: string,
	sourceType: CsvSourceType,
	referenceMonth: string,
	importId: string,
	accountName: string
): Promise<{ insertedCount: number } | { errorMessage: string }> {
	const persisted = await persistImportTransactions(
		rows,
		householdId,
		userId,
		sourceType,
		referenceMonth,
		accountName
	);
	if ('errorMessage' in persisted) {
		await markImportFailed(
			importId,
			`transactions insert failed: ${persisted.errorMessage}`
		);
		return { errorMessage: INTERNAL_ERROR_MESSAGE };
	}
	const insertedTransactions = persisted.insertedTransactions;
	const accessError = await grantImportedTransactionAccess(
		insertedTransactions,
		userId
	);
	if (accessError) {
		await markImportFailed(
			importId,
			`transaction_access insert failed: ${accessError}`
		);
		return { errorMessage: INTERNAL_ERROR_MESSAGE };
	}
	const insertedIds = insertedTransactions.map((transaction) => transaction.id);
	if (insertedIds.length === 0) return { insertedCount: 0 };
	if (!(await verifyImportedTransactions(insertedIds, householdId))) {
		await markImportFailed(importId, 'persisted transaction count mismatch');
		return {
			errorMessage:
				'A importação não encontrou as transações recém-gravadas. Nada foi classificado.'
		};
	}
	try {
		await classifyTransactions(supabaseAdmin, householdId, insertedIds, userId);
	} catch (error) {
		await markImportFailed(importId, `classification failed: ${String(error)}`);
		return {
			errorMessage:
				'As transações foram importadas, mas a classificação automática falhou. Tente classificar novamente.'
		};
	}
	await suggestTransferPairs(supabaseAdmin, householdId, insertedIds);
	return { insertedCount: insertedTransactions.length };
}

type RepairTransaction = {
	id: string;
	created_by_user_id: string;
	owner_profile: { type?: string; user_id?: string | null } | null;
};

function missingAccessRows(
	transactions: RepairTransaction[],
	householdMembers: Set<string>,
	existingSet: Set<string>
) {
	const rows: {
		transaction_id: string;
		user_id: string;
		can_read: boolean;
		can_edit: boolean;
	}[] = [];
	for (const transaction of transactions) {
		const profile = transaction.owner_profile;
		const targetUserIds =
			profile?.type === 'shared'
				? householdMembers
				: new Set([transaction.created_by_user_id, profile?.user_id]);
		for (const userId of targetUserIds) {
			if (!userId || !householdMembers.has(userId)) continue;
			if (existingSet.has(`${transaction.id}|${userId}`)) continue;
			rows.push({
				transaction_id: transaction.id,
				user_id: userId,
				can_read: true,
				can_edit:
					userId === transaction.created_by_user_id ||
					profile?.type === 'shared'
			});
		}
	}
	return rows;
}

// Checked before anything is read or written. Confirming classifies the new
// rows with the LLM, and without a valid preview token it extracts the upload
// again, so it spends the same budget as preview.
async function confirmRefusal(referenceMonth: string, userId: string) {
	if (!isIsoMonth(referenceMonth)) {
		return fail(400, {
			success: false,
			message: 'Mês de referência inválido'
		});
	}
	if (
		!(await checkPersistentRateLimit(supabaseAdmin, userId, LLM_RATE_LIMIT))
	) {
		return fail(429, { success: false, message: LLM_RATE_LIMIT_MESSAGE });
	}
	return null;
}

export const load: PageServerLoad = async ({
	locals: { supabase, safeGetSession }
}) => {
	const empty = { accounts: [], coverage: { months: [], rows: [] } };
	const { user } = await safeGetSession();
	const householdId = user ? await getUserHouseholdId(supabase, user.id) : null;
	if (!householdId) return empty;
	const currentMonth = new Date().toISOString().slice(0, 7);
	const [accounts, coverage] = await Promise.all([
		loadAccountNames(supabase, householdId),
		loadCoverage(supabase, householdId, currentMonth)
	]);
	return { accounts, coverage };
};

export const actions: Actions = {
	preview: async ({ request, locals: { supabase, safeGetSession } }) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const formData = await request.formData();
		const referenceMonth = formData.get('reference_month')?.toString() ?? '';

		if (!isIsoMonth(referenceMonth)) {
			return fail(400, {
				success: false,
				message: 'Mês de referência inválido'
			});
		}

		// Previews may run image or text extraction through the LLM; the
		// budget is shared with every other LLM entry point for this user.
		if (
			!(await checkPersistentRateLimit(supabaseAdmin, user.id, LLM_RATE_LIMIT))
		) {
			return fail(429, { success: false, message: LLM_RATE_LIMIT_MESSAGE });
		}

		const accountName = normalizeAccountName(formData.get('account_name'));
		if (!accountName) {
			return fail(400, { success: false, message: ACCOUNT_REQUIRED_MESSAGE });
		}

		let resolved;
		try {
			resolved = await resolveImportInput(formData, referenceMonth);
		} catch (error) {
			if (error instanceof ImportRefusedError) {
				return fail(400, { success: false, message: error.message });
			}
			throw error;
		}
		if (!resolved) {
			return fail(400, { success: false, message: NO_IMPORT_INPUT_MESSAGE });
		}
		const rows = assignImportDedupKeys(resolved.rows);
		if (rows.length === 0) {
			return fail(400, {
				success: false,
				message: emptyImportRowsMessage(resolved)
			});
		}

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId) {
			return fail(400, {
				success: false,
				message: 'Usuário não pertence a um grupo'
			});
		}

		const plan = planImport(
			rows,
			await loadExistingForRange(supabase, householdId, rows),
			{ accountName, sourceType: resolved.sourceType }
		);

		const previewToken = signPreview({
			householdId,
			userId: user.id,
			sourceType: resolved.sourceType,
			sourceName: resolved.sourceName,
			accountName,
			rows: resolved.rows
		});

		const previewRows = rows.slice(0, 10).map((r) => ({
			...r,
			duplicate: plan.keys.has(r.dedup_key)
		}));

		const closingMonth = invoiceClosingMonth(
			resolved.sourceType,
			rows,
			referenceMonth
		);

		return {
			success: true,
			preview: previewRows,
			total: rows.length,
			duplicates: plan.exactDuplicates,
			possible_duplicates: plan.possible,
			filename: resolved.sourceName,
			reference_month: closingMonth,
			reference_month_inferred: closingMonth !== referenceMonth,
			source_type: resolved.sourceType,
			mapping_source: resolved.mappingSource,
			mapping_confidence: resolved.confidence,
			mapping_notes: resolved.notes,
			account_name: accountName,
			preview_token: previewToken
		};
	},

	confirm: async ({ request, locals: { supabase, safeGetSession } }) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const formData = await request.formData();
		const referenceMonth = formData.get('reference_month')?.toString() ?? '';

		const refused = await confirmRefusal(referenceMonth, user.id);
		if (refused) return refused;

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId) {
			return fail(400, {
				success: false,
				message: 'Usuário não pertence a um grupo'
			});
		}

		const input = await resolveConfirmInput(
			formData,
			referenceMonth,
			user.id,
			householdId
		);
		if ('error' in input) {
			return fail(400, { success: false, message: input.error });
		}
		const { resolved } = input;
		const rows = assignImportDedupKeys(resolved.rows);

		const { data: importRecord, error: importError } = await supabaseAdmin
			.from('transaction_imports')
			.insert({
				household_id: householdId,
				created_by_user_id: user.id,
				source_filename: resolved.sourceName,
				source_type: resolved.sourceType,
				account_name: resolved.accountName,
				status: 'parsed',
				row_count: rows.length,
				reference_month: referenceMonth
			})
			.select()
			.single();

		if (importError || !importRecord) {
			return fail(500, {
				success: false,
				message: logInternalError(
					'app/imports',
					importError ?? 'import insert returned no row'
				)
			});
		}

		const newRows = planImport(
			rows,
			await loadExistingForRange(supabase, householdId, rows),
			{ accountName: resolved.accountName, sourceType: resolved.sourceType }
		).toInsert;

		let insertedCount = 0;
		if (newRows.length > 0) {
			const result = await importAndClassifyRows(
				newRows,
				householdId,
				user.id,
				resolved.sourceType,
				referenceMonth,
				importRecord.id,
				resolved.accountName
			);
			if ('errorMessage' in result)
				return fail(500, { success: false, message: result.errorMessage });
			insertedCount = result.insertedCount;
		}

		await supabaseAdmin
			.from('transaction_imports')
			.update({ status: 'classified', row_count: insertedCount })
			.eq('id', importRecord.id);

		redirect(303, '/app/transactions');
	},

	repair_access: async ({ locals: { supabase, safeGetSession } }) => {
		const { user } = await safeGetSession();
		if (!user) return fail(401, { success: false, message: 'Não autenticado' });

		const householdId = await getUserHouseholdId(supabase, user.id);
		if (!householdId)
			return fail(400, { success: false, message: 'Sem grupo' });

		const isAdmin = await isHouseholdAdmin(supabase, householdId, user.id);
		if (!isAdmin) {
			return fail(403, {
				success: false,
				message: 'Apenas administradores podem reparar acessos'
			});
		}

		const { data: txs, error: txErr } = await supabaseAdmin
			.from('transactions')
			.select(
				'id, created_by_user_id, owner_profile:financial_profiles!transactions_owner_profile_id_fkey ( type, user_id )'
			)
			.eq('household_id', householdId);
		if (txErr)
			return fail(500, {
				success: false,
				message: logInternalError('app/imports', txErr)
			});

		const txIds = txs.map((t) => t.id);
		if (txIds.length === 0) {
			return { success: true, message: 'Nenhuma transação para reparar' };
		}

		const { data: existing, error: existingErr } = await supabaseAdmin
			.from('transaction_access')
			.select('transaction_id, user_id')
			.in('transaction_id', txIds);
		if (existingErr)
			return fail(500, {
				success: false,
				message: logInternalError('app/imports', existingErr)
			});

		const existingSet = new Set(
			existing.map((r) => `${r.transaction_id}|${r.user_id}`)
		);

		const householdMembers = new Set(
			await getHouseholdMembers(supabaseAdmin, householdId)
		);
		if (householdMembers.size === 0)
			return fail(500, {
				success: false,
				message: logInternalError(
					'app/imports',
					new Error('Membership lookup returned no members')
				)
			});
		const toInsert = missingAccessRows(
			txs as unknown as RepairTransaction[],
			householdMembers,
			existingSet
		);

		if (toInsert.length === 0) {
			return { success: true, message: 'Acesso já estava completo' };
		}

		const { error: insErr } = await supabaseAdmin
			.from('transaction_access')
			.insert(toInsert);
		if (insErr)
			return fail(500, {
				success: false,
				message: logInternalError('app/imports', insErr)
			});

		return {
			success: true,
			message: `${toInsert.length} permissões adicionadas em ${txIds.length} transações`
		};
	}
};
