import { describe, expect, it } from 'vitest';
import {
	matchTransferPairs,
	suggestTransferPairs,
	type PairRow
} from './transfer-pairs';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/types/database';

const NAMES = ['Maria Silva', 'Maria S'];

function row(overrides: Partial<PairRow> & { id: string }): PairRow {
	return {
		date: '2026-09-03',
		amount: 1000,
		description: 'PIX TRANSF Maria S03/09',
		source_name: 'Itaú conta',
		isTransfer: false,
		...overrides
	};
}

const nubankSide = row({
	id: 'nu',
	amount: -1000,
	description:
		'Transferência enviada pelo Pix - Maria Silva - •••.123.456-•• - ITAÚ UNIBANCO S.A.',
	source_name: 'Nubank conta'
});

function pairDatabase(failPage = false) {
	const inserted = Array.from({ length: 101 }, (_, index) => ({
		id: 'new-' + index,
		date: '2026-09-03',
		amount: index === 0 || index === 100 ? 1000 : index + 2000,
		description: 'Maria Silva',
		source_name: 'Itaú conta',
		is_transfer: false,
		financial_treatment_override: null,
		category_id: null,
		subcategory_id: null
	}));
	const candidate = {
		id: 'candidate',
		date: '2026-09-03',
		amount: -1000,
		description: 'Maria Silva',
		source_name: 'Nubank conta',
		is_transfer: false,
		financial_treatment_override: null,
		category_id: null,
		subcategory_id: null
	};
	const batches: string[][] = [];
	const writes: unknown[] = [];
	const db = {
		from(table: string) {
			let ids: string[] | undefined;
			let offset = 0;
			let updating = false;
			const builder = {
				select: () => builder,
				eq: () => builder,
				neq: () => builder,
				not: () => builder,
				gte: () => builder,
				lte: () => builder,
				order: () => builder,
				in: (_column: string, values: string[]) => {
					ids = values;
					batches.push(values);
					return builder;
				},
				range: (from: number) => {
					offset = from;
					return builder;
				},
				maybeSingle: () =>
					Promise.resolve({ data: { own_account_names: NAMES }, error: null }),
				update: (value: unknown) => {
					updating = true;
					writes.push(value);
					return builder;
				},
				then: (resolve: (value: unknown) => unknown) => {
					if (updating) return Promise.resolve({ error: null }).then(resolve);
					if (table === 'categories')
						return Promise.resolve({ data: [], error: null }).then(resolve);
					if (ids)
						return Promise.resolve({
							data: inserted.filter((r) => ids?.includes(r.id)),
							error: null
						}).then(resolve);
					if (failPage && offset === 1000)
						return Promise.resolve({
							data: null,
							error: { message: 'page failed' }
						}).then(resolve);
					const data =
						failPage && offset === 0
							? Array(1000).fill(candidate)
							: offset === 0
								? [candidate]
								: [];
					return Promise.resolve({ data, error: null }).then(resolve);
				}
			};
			return builder;
		}
	} as unknown as SupabaseClient<Database>;
	return { db, batches, writes, ids: inserted.map((r) => r.id) };
}

describe('suggestTransferPairs', () => {
	it('detects ambiguity across inserted ID batches', async () => {
		const { db, batches, writes, ids } = pairDatabase();
		expect(await suggestTransferPairs(db, 'household-a', ids)).toBe(0);
		expect(batches.map((batch) => batch.length)).toEqual([100, 1]);
		expect(writes).toEqual([]);
	});

	it('does not write when a later candidate page fails', async () => {
		const { db, writes, ids } = pairDatabase(true);
		expect(await suggestTransferPairs(db, 'household-a', ids.slice(0, 1))).toBe(
			0
		);
		expect(writes).toEqual([]);
	});
});

describe('matchTransferPairs', () => {
	it('pairs the September 3rd Pix between the Itaú and Nubank accounts', () => {
		const pairs = matchTransferPairs(
			[row({ id: 'itau' })],
			[nubankSide],
			NAMES
		);

		expect(pairs).toEqual([{ insertedId: 'itau', candidateId: 'nu' }]);
	});

	it('does not pair a reimbursement with a payment to someone else', () => {
		const careplus = row({
			id: 'cp',
			amount: 1222.44,
			date: '2026-09-15',
			description: 'SISPAG CARE PLUS'
		});
		const toJulia = row({
			id: 'gl',
			amount: -1222.44,
			date: '2026-09-15',
			description: 'Transferência enviada pelo Pix - Julia Costa Pereira',
			source_name: 'Nubank conta'
		});

		expect(matchTransferPairs([careplus], [toJulia], NAMES)).toEqual([]);
	});

	it('needs the same amount with the opposite sign within two days', () => {
		const inserted = [row({ id: 'itau' })];

		expect(
			matchTransferPairs(inserted, [{ ...nubankSide, amount: 1000 }], NAMES)
		).toEqual([]);
		expect(
			matchTransferPairs(inserted, [{ ...nubankSide, amount: -999.99 }], NAMES)
		).toEqual([]);
		expect(
			matchTransferPairs(
				inserted,
				[{ ...nubankSide, date: '2026-09-05' }],
				NAMES
			).length
		).toBe(1);
		expect(
			matchTransferPairs(
				inserted,
				[{ ...nubankSide, date: '2026-09-06' }],
				NAMES
			)
		).toEqual([]);
	});

	it('does not pair rows of the same account or rows without one', () => {
		const inserted = [row({ id: 'itau' })];

		expect(
			matchTransferPairs(
				inserted,
				[{ ...nubankSide, source_name: 'Itaú conta' }],
				NAMES
			)
		).toEqual([]);
		expect(
			matchTransferPairs(
				inserted,
				[{ ...nubankSide, source_name: null }],
				NAMES
			)
		).toEqual([]);
	});

	it('leaves rows already treated as transfers alone', () => {
		expect(
			matchTransferPairs(
				[row({ id: 'itau' })],
				[{ ...nubankSide, isTransfer: true }],
				NAMES
			)
		).toEqual([]);
		expect(
			matchTransferPairs(
				[row({ id: 'itau', isTransfer: true })],
				[nubankSide],
				NAMES
			)
		).toEqual([]);
	});

	it('does nothing until the household has registered its names', () => {
		expect(matchTransferPairs([row({ id: 'itau' })], [nubankSide], [])).toEqual(
			[]
		);
	});

	it('skips an ambiguous match instead of guessing', () => {
		const twin = { ...nubankSide, id: 'nu2' };

		expect(
			matchTransferPairs([row({ id: 'itau' })], [nubankSide, twin], NAMES)
		).toEqual([]);
		// Two new rows competing for one counterpart.
		expect(
			matchTransferPairs(
				[row({ id: 'a' }), row({ id: 'b' })],
				[nubankSide],
				NAMES
			)
		).toEqual([]);
	});

	it('pairs several unambiguous transfers in one import', () => {
		const second = row({ id: 'itau2', amount: 250, date: '2026-09-10' });
		const secondOther = {
			...nubankSide,
			id: 'nu2',
			amount: -250,
			date: '2026-09-10'
		};

		expect(
			matchTransferPairs(
				[row({ id: 'itau' }), second],
				[nubankSide, secondOther],
				NAMES
			)
		).toEqual([
			{ insertedId: 'itau', candidateId: 'nu' },
			{ insertedId: 'itau2', candidateId: 'nu2' }
		]);
	});
});
