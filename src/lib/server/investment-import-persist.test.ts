import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedB3File } from './investment-import';
import { INTERNAL_ERROR_MESSAGE } from './errors';

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('$lib/server/supabase', () => ({ supabaseAdmin: db }));
import { persistParsedB3File } from './investment-import-persist';

const spec = {
	productKey: 'key-a',
	name: 'Ativo fictício',
	ticker: null,
	issuer: null,
	assetClass: 'acao' as const,
	taxBucket: 'acoes' as const,
	classGuessed: false
};
const parsed: ParsedB3File = {
	kind: 'posicao',
	positions: [
		{
			spec,
			rawProduct: 'Ativo fictício',
			institution: null,
			quantity: 1012,
			closePrice: 1,
			grossValue: null,
			netValue: 1012,
			appliedValue: null,
			issueDate: null,
			maturityDate: null,
			indexType: null
		}
	],
	events: [],
	warnings: []
};

function mockReads(failSecondPage = false) {
	db.from.mockImplementation((table: string) => {
		let offset = 0;
		const builder = {
			select: () => builder,
			eq: () => builder,
			in: () => builder,
			lt: () => builder,
			lte: () => builder,
			order: () => builder,
			range: (from: number) => {
				offset = from;
				return builder;
			},
			then: (resolve: (value: unknown) => unknown) => {
				if (table === 'investment_events' && offset === 1000 && failSecondPage)
					return Promise.resolve({
						data: null,
						error: { message: 'private detail' }
					}).then(resolve);
				const event = {
					asset_id: 'asset-a',
					event_date: '2026-01-02',
					event_type: 'compra',
					direction: 'credit',
					quantity: 1,
					unit_price: 1,
					total_value: 1,
					source: 'b3_movimentacao'
				};
				const data =
					table === 'investment_assets'
						? [{ id: 'asset-a', product_key: 'key-a' }]
						: table === 'investment_snapshots'
							? [
									{
										asset_id: 'asset-a',
										snapshot_date: '2026-01-01',
										quantity: 10,
										close_price: 1,
										net_value: 10
									}
								]
							: offset === 0
								? Array(1000).fill(event)
								: offset === 1000
									? [event]
									: [];
				return Promise.resolve({ data, error: null }).then(resolve);
			}
		};
		return builder;
	});
}

beforeEach(() => {
	db.from.mockReset();
	db.rpc.mockReset();
});

describe('B3 persistence', () => {
	it('aborts before RPC when the second event page fails', async () => {
		mockReads(true);
		const result = await persistParsedB3File(
			'household-a',
			'user-a',
			parsed,
			'posicao.xlsx',
			'2026-02-01'
		);
		expect(result.errorMessage).toBe(INTERNAL_ERROR_MESSAGE);
		expect(db.rpc).not.toHaveBeenCalled();
	});

	it('reconciles all 1001 events and returns RPC counts', async () => {
		mockReads();
		db.rpc.mockResolvedValue({
			data: { import_id: 'import-a', assets_created: 0, inserted: 1 },
			error: null
		});
		const result = await persistParsedB3File(
			'household-a',
			'user-a',
			parsed,
			'posicao.xlsx',
			'2026-02-01'
		);
		expect(result).toMatchObject({
			importId: 'import-a',
			assetsCreated: 0,
			inserted: 1,
			skippedDuplicates: 0,
			reconciliation: [
				{
					assetId: 'asset-a',
					derivedQuantity: 1011,
					officialQuantity: 1012,
					delta: 1
				}
			]
		});
		expect(db.rpc).toHaveBeenCalledWith(
			'persist_b3_import',
			expect.objectContaining({
				p_household_id: 'household-a',
				p_user_id: 'user-a'
			})
		);
	});

	it('reports duplicate counts and sanitizes RPC failures', async () => {
		const eventsFile: ParsedB3File = {
			kind: 'movimentacao',
			positions: [],
			events: [
				{
					spec,
					rawProduct: 'A',
					eventDate: '2026-01-01',
					eventType: 'compra',
					direction: 'credit',
					quantity: 1,
					unitPrice: 1,
					totalValue: 1,
					institution: null,
					source: 'b3_movimentacao',
					dedupKey: 'a'
				},
				{
					spec,
					rawProduct: 'A',
					eventDate: '2026-01-01',
					eventType: 'compra',
					direction: 'credit',
					quantity: 1,
					unitPrice: 1,
					totalValue: 1,
					institution: null,
					source: 'b3_movimentacao',
					dedupKey: 'a'
				}
			],
			warnings: []
		};
		db.rpc.mockResolvedValueOnce({
			data: { import_id: 'import-b', assets_created: 1, inserted: 1 },
			error: null
		});
		db.rpc.mockResolvedValueOnce({
			data: null,
			error: { message: 'private constraint detail' }
		});
		expect(
			await persistParsedB3File(
				'household-a',
				'user-a',
				eventsFile,
				'events.xlsx',
				null
			)
		).toMatchObject({
			importId: 'import-b',
			assetsCreated: 1,
			inserted: 1,
			skippedDuplicates: 1
		});
		expect(
			await persistParsedB3File(
				'household-a',
				'user-a',
				eventsFile,
				'events.xlsx',
				null
			)
		).toMatchObject({
			importId: '',
			inserted: 0,
			errorMessage: INTERNAL_ERROR_MESSAGE
		});
	});
});
