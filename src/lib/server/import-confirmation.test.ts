import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INTERNAL_ERROR_MESSAGE } from '$lib/server/errors';
import { actions } from '../../routes/app/imports/+page.server';
import { supabaseAdmin } from '$lib/server/supabase';
import { getUserHouseholdId } from '$lib/server/household';
import { isHouseholdAdmin } from '$lib/server/access';
import { resolveImportMapping } from '$lib/server/import-mapping';
import { assignImportDedupKeys, detectMapping } from '$lib/server/csv-parser';
import { classifyTransactions } from '$lib/server/classifier';
import {
	extractRowsFromText,
	extractTextFromPdf,
	isPdf
} from '$lib/server/import-extract';
import { verifyPreview } from '$lib/server/import-preview-token';
import { suggestTransferPairs } from '$lib/server/transfer-pairs';
import { checkPersistentRateLimit } from '$lib/server/rate-limit';

vi.mock('@sveltejs/kit', () => ({
	fail: (status: number, data: Record<string, unknown>) => ({
		status,
		...data
	}),
	redirect: vi.fn()
}));
vi.mock('$lib/server/supabase', () => ({
	supabaseAdmin: { from: vi.fn(), rpc: vi.fn() }
}));
vi.mock('$lib/server/rate-limit', () => ({
	checkPersistentRateLimit: vi.fn(async () => true)
}));
vi.mock('$lib/server/household', () => ({
	getUserHouseholdId: vi.fn()
}));
vi.mock('$lib/server/classifier', () => ({ classifyTransactions: vi.fn() }));
vi.mock('$lib/server/access', () => ({ isHouseholdAdmin: vi.fn() }));
vi.mock('$lib/server/import-mapping', () => ({
	resolveImportMapping: vi.fn()
}));
// resolveReferenceMonth stays real: the point of these tests is which month a
// row is filed under, so stubbing it would assert nothing.
vi.mock('$lib/server/csv-parser', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/csv-parser')>()),
	assignImportDedupKeys: vi.fn(),
	detectMapping: vi.fn()
}));
vi.mock('$lib/server/import-preview-token', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('$lib/server/import-preview-token')
	>()),
	verifyPreview: vi.fn()
}));
// Pair suggestions read through the same admin client the confirm test
// queues its own queries on, so they are exercised on their own.
vi.mock('$lib/server/transfer-pairs', () => ({
	suggestTransferPairs: vi.fn(async () => 0)
}));
vi.mock('$lib/server/import-extract', () => ({
	detectImageMimeType: vi.fn(),
	extractRowsFromImage: vi.fn(),
	extractRowsFromText: vi.fn(),
	extractTextFromPdf: vi.fn(),
	isPdf: vi.fn()
}));

type QueryResult = {
	data?: unknown;
	error?: { message: string } | null;
};

class QueryMock {
	calls: Array<{ method: string; args: unknown[] }> = [];

	constructor(
		private readonly result: QueryResult = { data: null, error: null }
	) {}

	upsert(...args: unknown[]) {
		this.calls.push({ method: 'upsert', args });
		return this;
	}
	update(...args: unknown[]) {
		this.calls.push({ method: 'update', args });
		return this;
	}
	select(...args: unknown[]) {
		this.calls.push({ method: 'select', args });
		return this;
	}
	eq(...args: unknown[]) {
		this.calls.push({ method: 'eq', args });
		return this;
	}
	gte(...args: unknown[]) {
		this.calls.push({ method: 'gte', args });
		return this;
	}
	lte(...args: unknown[]) {
		this.calls.push({ method: 'lte', args });
		return this;
	}
	in(...args: unknown[]) {
		this.calls.push({ method: 'in', args });
		return this;
	}
	order(...args: unknown[]) {
		this.calls.push({ method: 'order', args });
		return this;
	}
	range(...args: unknown[]) {
		this.calls.push({ method: 'range', args });
		return this;
	}
	then(resolve: (value: QueryResult) => unknown) {
		return Promise.resolve(resolve(this.result));
	}
}

function requestWithImport() {
	const formData = new FormData();
	formData.set('reference_month', '2026-05');
	formData.set('account_name', 'Itaú conta');
	formData.set('pasted_text', 'date,title,amount\n2026-05-01,Mercado,10');
	return { formData: async () => formData } as never;
}

const mockedAdminFrom = vi.mocked(supabaseAdmin.from);
const mockedAdminRpc = vi.mocked(supabaseAdmin.rpc);

function mockPersistedImport(transactionIds = ['tx-a']) {
	mockedAdminRpc.mockResolvedValue({
		data: { import_id: 'import-a', transaction_ids: transactionIds },
		error: null
	} as never);
}

function mockCompletedImport(transactionIds = ['tx-a']) {
	mockPersistedImport(transactionIds);
	const status = new QueryMock();
	mockedAdminFrom.mockReturnValue(status as never);
	return status;
}

function persistedRows() {
	return mockedAdminRpc.mock.calls[0][1]?.p_rows as Array<
		Record<string, unknown>
	>;
}

beforeEach(() => {
	mockedAdminFrom.mockReset();
	vi.mocked(getUserHouseholdId).mockReset();
	mockedAdminRpc.mockReset();
	vi.mocked(isHouseholdAdmin).mockReset();
	vi.mocked(resolveImportMapping).mockReset();
	vi.mocked(assignImportDedupKeys).mockReset();
	vi.mocked(detectMapping).mockReset();
	vi.mocked(classifyTransactions).mockReset();
	vi.mocked(verifyPreview).mockReset();
	vi.mocked(suggestTransferPairs).mockClear();
	vi.mocked(verifyPreview).mockReturnValue(null);
	vi.mocked(getUserHouseholdId).mockResolvedValue('household-a');
	vi.mocked(isHouseholdAdmin).mockResolvedValue(true);
	vi.mocked(detectMapping).mockReturnValue({} as never);
	vi.mocked(assignImportDedupKeys).mockImplementation((rows) =>
		rows.map((row) => ({ ...row, dedup_key: 'dedup-a' }))
	);
	vi.mocked(resolveImportMapping).mockResolvedValue({
		rows: [
			{
				date: '2026-05-01',
				description: 'Mercado',
				clean_description: 'MERCADO',
				amount: -10,
				currency: 'BRL'
			}
		],
		sourceType: 'bank_account',
		mappingSource: 'deterministic',
		confidence: 1,
		notes: undefined
	} as never);
	vi.mocked(classifyTransactions).mockResolvedValue([]);
	vi.mocked(isPdf).mockReset();
	vi.mocked(extractTextFromPdf).mockReset();
	vi.mocked(extractRowsFromText).mockReset();
	vi.mocked(isPdf).mockReturnValue(false);
});

function requestWithPdf() {
	const formData = new FormData();
	formData.set('reference_month', '2026-08');
	formData.set('account_name', 'Itaú conta');
	formData.set('source_type', 'bank_account');
	formData.set(
		'file',
		new File([Buffer.from('%PDF-1.4 conteudo')], 'itau_extrato.pdf', {
			type: 'application/pdf'
		})
	);
	return { formData: async () => formData } as never;
}

const previewLocals = {
	supabase: { from: () => new QueryMock({ data: [], error: null }) },
	safeGetSession: async () => ({ user: { id: 'user-a' } })
};

describe('PDF statement import', () => {
	it('extracts the text layer and forwards it to the AI extraction', async () => {
		vi.mocked(isPdf).mockReturnValue(true);
		vi.mocked(extractTextFromPdf).mockResolvedValue({
			text: '12/08/2026 PIX TRANSF FERNAND12/08 -53,50'.padEnd(200, ' .'),
			pages: 3
		});
		vi.mocked(extractRowsFromText).mockResolvedValue({
			rows: [
				{
					date: '2026-08-12',
					description: 'PIX TRANSF FERNAND12/08',
					clean_description: 'PIX TRANSF FERNAND',
					amount: -53.5,
					currency: 'BRL'
				}
			],
			confidence: 0.9
		} as never);

		const result = (await actions.preview({
			request: requestWithPdf(),
			locals: previewLocals
		} as never)) as never as {
			success: boolean;
			total: number;
			filename: string;
			mapping_source: string;
		};

		expect(vi.mocked(extractRowsFromText).mock.calls[0][1]).toBe(
			'bank_account'
		);
		expect(vi.mocked(extractRowsFromText).mock.calls[0][2]).toBe('2026-08');
		expect(result.success).toBe(true);
		expect(result.total).toBe(1);
		expect(result.filename).toBe('itau_extrato.pdf');
		expect(result.mapping_source).toBe('llm');
	});

	it('reads only the first 120k characters of a huge PDF and says so', async () => {
		vi.mocked(isPdf).mockReturnValue(true);
		vi.mocked(extractTextFromPdf).mockResolvedValue({
			text: 'x'.repeat(130_000),
			pages: 40
		});
		vi.mocked(extractRowsFromText).mockResolvedValue({
			rows: [
				{
					date: '2026-08-12',
					description: 'PIX',
					clean_description: 'PIX',
					amount: -1,
					currency: 'BRL'
				}
			],
			confidence: 0.9
		} as never);

		const result = (await actions.preview({
			request: requestWithPdf(),
			locals: previewLocals
		} as never)) as never as {
			mapping_notes: string;
			mapping_confidence: number;
		};

		expect(vi.mocked(extractRowsFromText).mock.calls[0][0]).toHaveLength(
			120_000
		);
		expect(result.mapping_notes).toContain('muito longo');
		expect(result.mapping_confidence).toBe(0.6);
	});

	it('explains that a scanned PDF has no text layer instead of calling the AI', async () => {
		vi.mocked(isPdf).mockReturnValue(true);
		vi.mocked(extractTextFromPdf).mockResolvedValue({ text: '', pages: 2 });

		const result = (await actions.preview({
			request: requestWithPdf(),
			locals: previewLocals
		} as never)) as never as { message: string };

		expect(result.message).toContain('não contém texto selecionável');
		expect(extractRowsFromText).not.toHaveBeenCalled();
	});

	it('reports an unreadable PDF when text extraction fails', async () => {
		vi.mocked(isPdf).mockReturnValue(true);
		vi.mocked(extractTextFromPdf).mockResolvedValue(null);

		const result = (await actions.preview({
			request: requestWithPdf(),
			locals: previewLocals
		} as never)) as never as { message: string };

		expect(result.message).toContain('Não foi possível ler o PDF');
		expect(extractRowsFromText).not.toHaveBeenCalled();
	});
});

describe('pasted text', () => {
	const preview = (text: string) => {
		const formData = new FormData();
		formData.set('reference_month', '2026-08');
		formData.set('account_name', 'Itaú conta');
		formData.set('source_type', 'bank_account');
		formData.set('pasted_text', text);
		return actions.preview({
			request: { formData: async () => formData },
			locals: previewLocals
		} as never) as never as Promise<Record<string, unknown>>;
	};

	it('hands a long CSV over whole', async () => {
		const csv =
			'date,title,amount\n' +
			'2026-08-01,Compra de teste com nome longo,10\n'.repeat(700);

		await preview(csv);

		const buffer = vi.mocked(resolveImportMapping).mock.calls[0][0];
		expect(buffer.toString('utf-8')).toHaveLength(csv.trim().length);
	});

	it('reads long free text up to the statement limit and says so', async () => {
		vi.mocked(detectMapping).mockReturnValue(null as never);
		vi.mocked(extractRowsFromText).mockResolvedValue({
			rows: [
				{
					date: '2026-08-12',
					description: 'PIX',
					clean_description: 'PIX',
					amount: -1,
					currency: 'BRL'
				}
			],
			confidence: 0.9
		} as never);

		const result = await preview('x'.repeat(130_000));

		expect(vi.mocked(extractRowsFromText).mock.calls[0][0]).toHaveLength(
			120_000
		);
		expect(result.mapping_notes).toContain('muito longo');
	});
});

describe('import confirm guards', () => {
	function confirmEvent(referenceMonth: string) {
		const formData = new FormData();
		formData.set('reference_month', referenceMonth);
		formData.set('account_name', 'Itaú conta');
		return {
			request: { formData: async () => formData },
			locals: {
				supabase: { from: () => new QueryMock({ data: [], error: null }) },
				safeGetSession: async () => ({ user: { id: 'user-a' } })
			}
		} as never;
	}

	it('refuses a malformed reference month before touching the database', async () => {
		const result = await actions.confirm(confirmEvent('2026-13'));

		expect(result).toMatchObject({ status: 400 });
		expect(mockedAdminFrom).not.toHaveBeenCalled();
	});

	it('refuses an oversized paste with its reason instead of crashing', async () => {
		const formData = new FormData();
		formData.set('reference_month', '2026-07');
		formData.set('account_name', 'Itaú conta');
		formData.set('pasted_text', 'x'.repeat(20_000_000));

		const result = await actions.confirm({
			request: { formData: async () => formData },
			locals: previewLocals
		} as never);

		expect(result).toMatchObject({
			status: 400,
			message: expect.stringContaining('grande demais')
		});
	});

	it('spends the shared LLM budget, since confirming classifies the rows', async () => {
		vi.mocked(checkPersistentRateLimit).mockResolvedValueOnce(false);

		const result = await actions.confirm(confirmEvent('2026-07'));

		expect(result).toMatchObject({ status: 429 });
		expect(mockedAdminFrom).not.toHaveBeenCalled();
		expect(classifyTransactions).not.toHaveBeenCalled();
	});
});

describe('reference month by source', () => {
	function confirmWithRows(
		sourceType: string,
		rows: Array<{ date: string }>,
		referenceMonth: string
	) {
		vi.mocked(resolveImportMapping).mockResolvedValue({
			rows: rows.map((row) => ({
				date: row.date,
				description: 'Compra',
				clean_description: 'COMPRA',
				amount: -10,
				currency: 'BRL'
			})),
			sourceType,
			mappingSource: 'deterministic',
			confidence: 1
		} as never);
		mockPersistedImport([]);
		const formData = new FormData();
		formData.set('reference_month', referenceMonth);
		formData.set('account_name', 'Itaú conta');
		formData.set('source_type', sourceType);
		formData.set(
			'file',
			new File([Buffer.from('data,desc,valor')], 'extrato.csv', {
				type: 'text/csv'
			})
		);
		return {
			run: () =>
				actions.confirm({
					request: { formData: async () => formData },
					locals: {
						supabase: { from: () => new QueryMock({ data: [], error: null }) },
						safeGetSession: async () => ({ user: { id: 'user-a' } })
					}
				} as never)
		};
	}

	function insertedMonths() {
		return persistedRows().map((row) => row.reference_month);
	}

	// A 60-day statement covers two months, and each row belongs to the month
	// of its own date. Filing all of it under the month chosen at upload is
	// what made June and July spending show up as August.
	it('splits a statement across the months of its own rows', async () => {
		const { run } = confirmWithRows(
			'bank_account',
			[{ date: '2026-06-20' }, { date: '2026-07-15' }, { date: '2026-08-03' }],
			'2026-08'
		);

		await run();

		expect(insertedMonths()).toEqual(['2026-06', '2026-07', '2026-08']);
	});

	// The month typed at upload is a guess made on the day the invoice
	// arrives, which is a month after it closed. The file knows better: its
	// newest purchase falls on or just before the closing date.
	it('takes the closing month from the invoice, not from the form', async () => {
		const { run } = confirmWithRows(
			'credit_card',
			[{ date: '2026-07-27' }, { date: '2026-08-26' }],
			'2026-09'
		);

		await run();

		expect(insertedMonths()).toEqual(['2026-08', '2026-08']);
	});

	// The invoice stays whole: a purchase made before the previous closing
	// carries the same label as one made on the closing day itself.
	it('keeps every credit card row on the same closing month', async () => {
		const { run } = confirmWithRows(
			'credit_card',
			[{ date: '2026-06-26' }, { date: '2026-07-26' }],
			'2026-08'
		);

		await run();

		expect(insertedMonths()).toEqual(['2026-07', '2026-07']);
	});

	it('falls back to the chosen month when the invoice has no usable date', async () => {
		const { run } = confirmWithRows(
			'credit_card',
			[{ date: 'sem data' }, { date: '' }],
			'2026-08'
		);

		await run();

		expect(insertedMonths()).toEqual(['2026-08', '2026-08']);
	});
});

describe('import confirmation', () => {
	const confirmImport = (
		existingKeys = new QueryMock({ data: [], error: null })
	) =>
		actions.confirm({
			request: requestWithImport(),
			locals: {
				supabase: { from: () => existingKeys },
				safeGetSession: async () => ({ user: { id: 'user-a' } })
			}
		} as never);

	it('atomically persists scoped rows before classifying only the IDs returned', async () => {
		const status = mockCompletedImport();

		await confirmImport();

		expect(mockedAdminRpc).toHaveBeenCalledWith('persist_bank_import', {
			p_household_id: 'household-a',
			p_user_id: 'user-a',
			p_source_filename: 'texto-colado.csv',
			p_source_type: 'bank_account',
			p_account_name: 'Itaú conta',
			p_reference_month: '2026-05',
			p_rows: [
				expect.objectContaining({
					import_dedup_key: 'dedup-a',
					review_status: 'needs_review'
				})
			]
		});
		expect(classifyTransactions).toHaveBeenCalledWith(
			supabaseAdmin,
			'household-a',
			['tx-a'],
			'user-a'
		);
		expect(mockedAdminFrom.mock.calls).toEqual([['transaction_imports']]);
		expect(status.calls).toEqual([
			{ method: 'update', args: [{ status: 'classified' }] },
			{ method: 'eq', args: ['id', 'import-a'] },
			{ method: 'eq', args: ['household_id', 'household-a'] }
		]);
	});

	it('skips classification and further writes if atomic persistence fails', async () => {
		mockedAdminRpc.mockResolvedValue({
			data: null,
			error: { message: 'constraint failure' }
		} as never);

		expect(await confirmImport()).toMatchObject({
			status: 500,
			message: INTERNAL_ERROR_MESSAGE
		});
		expect(mockedAdminFrom).not.toHaveBeenCalled();
		expect(classifyTransactions).not.toHaveBeenCalled();
	});

	it('finishes a duplicate-only import without classifying or changing existing transactions', async () => {
		mockPersistedImport([]);

		await confirmImport(
			new QueryMock({
				data: [
					{
						import_dedup_key: 'dedup-a',
						source_name: 'Itaú conta',
						source_type: 'bank_account'
					}
				],
				error: null
			})
		);

		expect(persistedRows()).toEqual([]);
		expect(mockedAdminFrom).not.toHaveBeenCalled();
		expect(classifyTransactions).not.toHaveBeenCalled();
	});

	it('tells the user when the database already had a row they cannot see', async () => {
		mockPersistedImport([]);

		expect(await confirmImport()).toMatchObject({
			success: true,
			message: expect.stringContaining('1 transação(ões) já existiam')
		});
	});

	it('preserves the parsed import when classification fails, so saved rows remain recoverable', async () => {
		mockPersistedImport();
		vi.mocked(classifyTransactions).mockRejectedValue(
			new Error('provider unavailable')
		);

		expect(await confirmImport()).toMatchObject({
			status: 500,
			message:
				'As transações foram importadas, mas a classificação automática falhou. Abra Revisar e use "Classificar com IA".'
		});
		expect(mockedAdminRpc).toHaveBeenCalledOnce();
		expect(mockedAdminFrom).not.toHaveBeenCalled();
		expect(suggestTransferPairs).not.toHaveBeenCalled();
	});

	it('keeps provider errors available for review without marking the import classified', async () => {
		mockPersistedImport();
		vi.mocked(classifyTransactions).mockResolvedValue([
			{ id: 'tx-a', method: 'llm', needs_review: true, failed: true }
		]);
		await confirmImport();
		expect(mockedAdminFrom).not.toHaveBeenCalled();
		expect(suggestTransferPairs).toHaveBeenCalledOnce();
	});

	it('bounds URL-sized ID batches without losing IDs from a large import', async () => {
		const ids = Array.from({ length: 1001 }, (_, index) => 'tx-' + index);
		mockCompletedImport(ids);

		await confirmImport();

		const classificationBatches = vi
			.mocked(classifyTransactions)
			.mock.calls.map((call) => call[2]);
		expect(classificationBatches.every((batch) => batch.length <= 100)).toBe(
			true
		);
		expect(classificationBatches.flat()).toEqual(ids);
		expect(suggestTransferPairs).toHaveBeenCalledExactlyOnceWith(
			supabaseAdmin,
			'household-a',
			ids
		);
	});
});

describe('import access repair', () => {
	function members(...ids: string[]) {
		return new QueryMock({
			data: ids.map((user_id) => ({ user_id })),
			error: null
		});
	}
	it.each(['membership', 'access lookup'] as const)(
		'does not insert when the %s lookup fails',
		async (failure) => {
			const transactions = new QueryMock({
				data: [
					{
						id: 'tx-a',
						created_by_user_id: 'user-a',
						owner_profile: { type: 'shared', user_id: null }
					}
				],
				error: null
			});
			const existing = new QueryMock({
				data: [],
				error: failure === 'access lookup' ? { message: 'lookup failed' } : null
			});
			const memberLookup =
				failure === 'membership'
					? new QueryMock({ data: null, error: { message: 'lookup failed' } })
					: members('user-a');
			const queries = [transactions, memberLookup, existing];
			mockedAdminFrom.mockImplementation(() => queries.shift() as never);
			const result = await actions.repair_access({
				locals: {
					supabase: {} as never,
					safeGetSession: async () => ({ user: { id: 'user-a' } })
				}
			} as never);
			expect(result).toMatchObject({
				status: 500,
				message: INTERNAL_ERROR_MESSAGE
			});
			expect(mockedAdminFrom).toHaveBeenCalledTimes(
				failure === 'membership' ? 2 : 3
			);
		}
	);

	it('only repairs access for current members, including shared transactions', async () => {
		const transactions = new QueryMock({
			data: [
				{
					id: 'tx-a',
					created_by_user_id: 'former-creator',
					owner_profile: { type: 'personal', user_id: 'user-b' }
				},
				{
					id: 'tx-b',
					created_by_user_id: 'user-a',
					owner_profile: { type: 'personal', user_id: 'former-owner' }
				},
				{
					id: 'tx-c',
					created_by_user_id: 'former-creator',
					owner_profile: { type: 'shared', user_id: null }
				}
			],
			error: null
		});
		const existing = new QueryMock({
			data: [{ transaction_id: 'tx-c', user_id: 'user-a' }],
			error: null
		});
		const insertion = new QueryMock({
			data: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
			error: null
		});
		const queries = [
			transactions,
			members('user-a', 'user-b'),
			existing,
			insertion
		];
		mockedAdminFrom.mockImplementation(() => queries.shift() as never);

		const result = await actions.repair_access({
			locals: {
				supabase: {} as never,
				safeGetSession: async () => ({ user: { id: 'user-a' } })
			}
		} as never);

		expect(result).toMatchObject({ success: true });
		expect(insertion.calls.filter((call) => call.method === 'upsert')).toEqual([
			{
				method: 'upsert',
				args: [
					[
						{
							transaction_id: 'tx-a',
							user_id: 'user-b',
							can_read: true,
							can_edit: false
						},
						{
							transaction_id: 'tx-b',
							user_id: 'user-a',
							can_read: true,
							can_edit: true
						},
						{
							transaction_id: 'tx-c',
							user_id: 'user-b',
							can_read: true,
							can_edit: true
						}
					],
					{ onConflict: 'transaction_id,user_id', ignoreDuplicates: true }
				]
			}
		]);
	});

	it('rejects non-admin users before reading transactions with the admin client', async () => {
		vi.mocked(isHouseholdAdmin).mockResolvedValue(false);

		const result = await actions.repair_access({
			locals: {
				supabase: {} as never,
				safeGetSession: async () => ({ user: { id: 'user-a' } })
			}
		} as never);

		expect(result).toMatchObject({ status: 403 });
		expect(mockedAdminFrom).not.toHaveBeenCalled();
	});

	it('paginates a large household and bounds access lookups and writes', async () => {
		const ids = Array.from({ length: 1001 }, (_, index) => `tx-${index}`);
		const transactions = ids.map((id) => ({
			id,
			created_by_user_id: id === ids.at(-1) ? 'user-b' : 'user-a',
			owner_profile: null
		}));
		const txPages = [
			transactions.slice(0, 1000),
			transactions.slice(1000),
			[],
			[],
			[]
		].map((data) => new QueryMock({ data, error: null }));
		const accessReads = Array.from(
			{ length: 11 },
			() => new QueryMock({ data: [], error: null })
		);
		const accessWrites = accessReads.map((_, index) => {
			const inserted = ids
				.slice(index * 100, (index + 1) * 100)
				.map((id) => ({ id }));
			return new QueryMock({ data: inserted, error: null });
		});
		const queries = [
			...txPages,
			members('user-a', 'user-b'),
			...accessReads,
			...accessWrites
		];
		mockedAdminFrom.mockImplementation(() => queries.shift() as never);

		const result = await actions.repair_access({
			locals: previewLocals
		} as never);

		expect(result).toEqual({
			success: true,
			message: '1001 permissões adicionadas em 1001 transações'
		});
		expect(txPages[1].calls).toContainEqual({
			method: 'range',
			args: [1000, 1999]
		});
		for (const [index, query] of accessReads.entries()) {
			const expectedIds = ids.slice(index * 100, (index + 1) * 100);
			expect(query.calls).toContainEqual({
				method: 'in',
				args: ['transaction_id', expectedIds]
			});
			const [written] = accessWrites[index].calls[0].args as [
				Array<{ transaction_id: string }>
			];
			expect(written.map((row) => row.transaction_id)).toEqual(expectedIds);
		}
		expect(accessWrites.at(-1)?.calls[0].args[0]).toEqual([
			{
				transaction_id: 'tx-1000',
				user_id: 'user-b',
				can_read: true,
				can_edit: true
			}
		]);
	});

	it('surfaces access repair persistence failures with the calculated permissions', async () => {
		const transactions = new QueryMock({
			data: [
				{
					id: 'tx-a',
					created_by_user_id: 'user-a',
					owner_profile: { type: 'shared', user_id: null }
				}
			],
			error: null
		});
		const existing = new QueryMock({ data: [], error: null });
		const insertion = new QueryMock({
			data: null,
			error: { message: 'repair insert failed' }
		});
		const queries = [
			transactions,
			members('user-a', 'user-b'),
			existing,
			insertion
		];
		mockedAdminFrom.mockImplementation(() => queries.shift() as never);

		const result = await actions.repair_access({
			locals: {
				supabase: {} as never,
				safeGetSession: async () => ({ user: { id: 'user-a' } })
			}
		} as never);

		expect(result).toMatchObject({
			status: 500,
			message: INTERNAL_ERROR_MESSAGE
		});
		expect(insertion.calls).toContainEqual({
			method: 'upsert',
			args: [
				[
					{
						transaction_id: 'tx-a',
						user_id: 'user-a',
						can_read: true,
						can_edit: true
					},
					{
						transaction_id: 'tx-a',
						user_id: 'user-b',
						can_read: true,
						can_edit: true
					}
				],
				{ onConflict: 'transaction_id,user_id', ignoreDuplicates: true }
			]
		});
	});
});

describe('reviewed preview token', () => {
	const reviewedRow = {
		date: '2026-05-01',
		description: 'Mercado',
		clean_description: 'MERCADO',
		amount: -10,
		currency: 'BRL'
	};

	function requestWithToken(extra: Record<string, string> = {}) {
		const formData = new FormData();
		formData.set('reference_month', '2026-05');
		formData.set('preview_token', 'signed-token');
		for (const [key, value] of Object.entries(extra)) formData.set(key, value);
		return { formData: async () => formData } as never;
	}

	function confirmAs(request: never) {
		return actions.confirm({
			request,
			locals: {
				supabase: {
					from: () => new QueryMock({ data: [], error: null })
				} as never,
				safeGetSession: async () => ({ user: { id: 'user-a' } })
			}
		} as never);
	}

	it('writes the rows the user reviewed without extracting again', async () => {
		vi.mocked(verifyPreview).mockReturnValue({
			v: 1,
			exp: Date.now() + 60_000,
			householdId: 'household-a',
			userId: 'user-a',
			sourceType: 'bank_account',
			sourceName: 'itau_extrato.pdf',
			accountName: 'Itaú conta',
			rows: [reviewedRow]
		});
		mockCompletedImport();

		await confirmAs(requestWithToken());

		expect(resolveImportMapping).not.toHaveBeenCalled();
		expect(extractRowsFromText).not.toHaveBeenCalled();
		expect(extractTextFromPdf).not.toHaveBeenCalled();
		expect(mockedAdminRpc).toHaveBeenCalledWith(
			'persist_bank_import',
			expect.objectContaining({
				p_source_type: 'bank_account',
				p_source_filename: 'itau_extrato.pdf',
				p_account_name: 'Itaú conta',
				p_rows: [expect.objectContaining({ description: 'Mercado' })]
			})
		);
	});

	it('ignores a token issued to another user and extracts the upload as before', async () => {
		vi.mocked(verifyPreview).mockReturnValue({
			v: 1,
			exp: Date.now() + 60_000,
			householdId: 'household-a',
			userId: 'user-b',
			sourceType: 'bank_account',
			sourceName: 'outro.pdf',
			accountName: 'Conta do outro',
			rows: [{ ...reviewedRow, description: 'Do outro usuário' }]
		});
		mockCompletedImport();

		await confirmAs(
			requestWithToken({
				account_name: 'Itaú conta',
				pasted_text: 'date,title,amount\n2026-05-01,Mercado,10'
			})
		);

		expect(resolveImportMapping).toHaveBeenCalledOnce();
	});

	it('ignores a token issued for a different household and extracts the upload as before', async () => {
		vi.mocked(verifyPreview).mockReturnValue({
			v: 1,
			exp: Date.now() + 60_000,
			householdId: 'household-b',
			userId: 'user-a',
			sourceType: 'bank_account',
			sourceName: 'itau_extrato.pdf',
			accountName: 'Itaú conta',
			rows: [reviewedRow]
		});

		mockCompletedImport();

		await confirmAs(
			requestWithToken({
				account_name: 'Itaú conta',
				pasted_text: 'date,title,amount\n2026-05-01,Mercado,10'
			})
		);

		expect(resolveImportMapping).toHaveBeenCalledOnce();
	});
});

describe('import account', () => {
	function requestWithoutAccount() {
		const formData = new FormData();
		formData.set('reference_month', '2026-05');
		formData.set('pasted_text', 'date,title,amount\n2026-05-01,Mercado,10');
		return { formData: async () => formData } as never;
	}

	it('asks for the account before spending any AI budget on the preview', async () => {
		const result = (await actions.preview({
			request: requestWithoutAccount(),
			locals: previewLocals
		} as never)) as never as { status: number; message: string };

		expect(result.status).toBe(400);
		expect(result.message).toContain('de qual conta');
		expect(resolveImportMapping).not.toHaveBeenCalled();
		expect(extractRowsFromText).not.toHaveBeenCalled();
	});

	it('hands the normalized account back with the preview', async () => {
		const formData = new FormData();
		formData.set('reference_month', '2026-05');
		formData.set('account_name', '  Nubank   conta ');
		formData.set('pasted_text', 'date,title,amount\n2026-05-01,Mercado,10');

		const result = (await actions.preview({
			request: { formData: async () => formData },
			locals: previewLocals
		} as never)) as never as { success: boolean; account_name: string };

		expect(result.success).toBe(true);
		expect(result.account_name).toBe('Nubank conta');
	});

	it('refuses to confirm an import with no account and writes nothing', async () => {
		const result = (await actions.confirm({
			request: requestWithoutAccount(),
			locals: {
				supabase: { from: () => new QueryMock({ data: [], error: null }) },
				safeGetSession: async () => ({ user: { id: 'user-a' } })
			}
		} as never)) as never as { status: number; message: string };

		expect(result.status).toBe(400);
		expect(result.message).toContain('de qual conta');
		expect(mockedAdminFrom).not.toHaveBeenCalled();
	});
});

describe('cross-source duplicates', () => {
	// The Pix as the statement PDF wrote it, already stored from a screenshot.
	const storedElsewhere = {
		id: 'e1',
		date: '2026-05-01',
		amount: -10,
		description: 'PIX MERCADO 01/05',
		clean_description: 'PIX MERCADO',
		source_name: 'Itaú conta',
		source_type: 'bank_account',
		import_dedup_key: 'other-source-key',
		review_status: 'confirmed'
	};

	const sessionLocals = (existing: unknown[]) => ({
		supabase: {
			from: () => new QueryMock({ data: existing, error: null })
		},
		safeGetSession: async () => ({ user: { id: 'user-a' } })
	});

	it('imports a row another source already recorded as ignored, with the reason', async () => {
		mockCompletedImport();

		await actions.confirm({
			request: requestWithImport(),
			locals: sessionLocals([storedElsewhere])
		} as never);

		const [inserted] = persistedRows();
		expect(inserted).toMatchObject({
			review_status: 'ignored',
			classification_method: 'system',
			classification_suggestion: {
				type: 'ignored',
				ignored_reason: 'possible_duplicate',
				duplicate_of: 'e1',
				duplicate_description: 'PIX MERCADO 01/05'
			}
		});
	});

	it('imports a row with nothing similar stored as a normal row to review', async () => {
		mockCompletedImport();

		await actions.confirm({
			request: requestWithImport(),
			locals: sessionLocals([])
		} as never);

		const [inserted] = persistedRows();
		expect(inserted).toMatchObject({
			review_status: 'needs_review',
			classification_method: 'imported',
			classification_suggestion: null
		});
	});

	it('suggests transfers between the own accounts once the rows are written', async () => {
		mockCompletedImport();

		await actions.confirm({
			request: requestWithImport(),
			locals: sessionLocals([])
		} as never);

		expect(suggestTransferPairs).toHaveBeenCalledWith(
			supabaseAdmin,
			'household-a',
			['tx-a']
		);
	});

	it('lists the possible duplicates in the preview without hiding them', async () => {
		const result = (await actions.preview({
			request: requestWithImport(),
			locals: sessionLocals([storedElsewhere])
		} as never)) as never as {
			duplicates: number;
			possible_duplicates: Array<{
				description: string;
				existing_description: string;
			}>;
		};

		expect(result.duplicates).toBe(0);
		expect(result.possible_duplicates).toEqual([
			expect.objectContaining({
				description: 'Mercado',
				existing_description: 'PIX MERCADO 01/05'
			})
		]);
	});
});
