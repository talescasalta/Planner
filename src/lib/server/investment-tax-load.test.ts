import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/household', () => ({
	getUserHouseholdId: async () => 'household-a'
}));
vi.mock('$lib/server/supabase', () => ({ supabaseAdmin: {} }));

import { load } from '../../routes/app/investments/taxes/+page.server';

function taxClient(failedTable?: string) {
	const filters: Array<[string, string, unknown]> = [];
	const client = {
		from(table: string) {
			let offset = 0;
			const builder = {
				select: () => builder,
				eq: (column: string, value: unknown) => {
					filters.push([table, column, value]);
					return builder;
				},
				order: () => builder,
				range: (from: number) => {
					offset = from;
					return builder;
				},
				then: (resolve: (value: unknown) => unknown) => {
					if (table === failedTable && offset === 1000)
						return Promise.resolve({
							data: null,
							error: { message: 'private detail' }
						}).then(resolve);
					const row =
						table === 'investment_assets'
							? {
									id: 'asset-a',
									owner_user_id: 'user-a',
									name: 'Ativo',
									ticker: null
								}
							: table === 'investment_darf_status'
								? { reference_month: '2026-01-01', paid: true }
								: { asset_id: 'asset-a' };
					const data =
						table === failedTable && offset === 0
							? Array(1000).fill(row)
							: table === 'investment_assets' && offset === 0
								? [row]
								: [];
					return Promise.resolve({ data, error: null }).then(resolve);
				}
			};
			return builder;
		}
	};
	return { client, filters };
}

describe('tax report reads', () => {
	it.each(['investment_assets', 'investment_events', 'investment_darf_status'])(
		'rejects a failed middle page of %s without exposing database details',
		async (table) => {
			const { client } = taxClient(table);
			await expect(
				load({
					locals: {
						supabase: client,
						safeGetSession: async () => ({ user: { id: 'user-a' } })
					}
				} as never)
			).rejects.toMatchObject({
				status: 500,
				body: { message: 'Não foi possível carregar a apuração de IR.' }
			});
		}
	);

	it('scopes every query to the household and the current owner', async () => {
		const { client, filters } = taxClient();
		await load({
			locals: {
				supabase: client,
				safeGetSession: async () => ({ user: { id: 'user-a' } })
			}
		} as never);
		for (const table of [
			'investment_assets',
			'investment_events',
			'investment_darf_status'
		])
			expect(filters).toContainEqual([table, 'household_id', 'household-a']);
		for (const table of ['investment_assets', 'investment_darf_status'])
			expect(filters).toContainEqual([table, 'owner_user_id', 'user-a']);
		expect(filters).toContainEqual([
			'investment_events',
			'investment_assets.owner_user_id',
			'user-a'
		]);
	});
});
