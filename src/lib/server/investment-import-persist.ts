import { supabaseAdmin } from '$lib/server/supabase';
import { selectAllStrict } from './supabase-paging';
import { logInternalError } from '$lib/server/errors';
import type { ParsedB3File, ParsedPosition } from './investment-import';
import {
	reconcile,
	type EventRow,
	type ReconciliationDiff,
	type SnapshotRow
} from './investment-positions';

// Persists a parsed B3 file for one owner. All writes go through supabaseAdmin
// (service role), so every statement filters household_id explicitly — RLS is
// not the guard on this path (see SECURITY.md).

export interface PersistResult {
	importId: string;
	assetsCreated: number;
	inserted: number;
	skippedDuplicates: number;
	reconciliation: ReconciliationDiff[];
	errorMessage?: string;
}

interface AssetRef {
	id: string;
	product_key: string;
}

// Compare only assets already held by this owner. A new asset has no baseline.
// Read everything before the RPC so a failed page cannot leave a partial import.
async function reconcilePositions(
	householdId: string,
	ownerUserId: string,
	positions: ParsedPosition[],
	snapshotDate: string
): Promise<ReconciliationDiff[]> {
	const assets = await selectAllStrict<AssetRef>(
		'investment_assets',
		(from, to) =>
			supabaseAdmin
				.from('investment_assets')
				.select('id, product_key')
				.eq('household_id', householdId)
				.eq('owner_user_id', ownerUserId)
				.order('id')
				.range(from, to)
	);
	const byKey = new Map(assets.map((a) => [a.product_key, a.id]));
	const official = positions.flatMap((p) => {
		const id = byKey.get(p.spec.productKey);
		return id ? [{ asset_id: id, quantity: p.quantity }] : [];
	});
	const ids = [...new Set(official.map((p) => p.asset_id))];
	const diffs: ReconciliationDiff[] = [];
	const batchSize = 100;
	for (let start = 0; start < ids.length; start += batchSize) {
		const batch = ids.slice(start, start + batchSize);
		const [snapshots, events] = await Promise.all([
			selectAllStrict<SnapshotRow>('investment_snapshots', (from, to) =>
				supabaseAdmin
					.from('investment_snapshots')
					.select('asset_id, snapshot_date, quantity, close_price, net_value')
					.eq('household_id', householdId)
					.in('asset_id', batch)
					.lt('snapshot_date', snapshotDate)
					.order('id')
					.range(from, to)
			),
			selectAllStrict<EventRow>('investment_events', (from, to) =>
				supabaseAdmin
					.from('investment_events')
					.select(
						'asset_id, event_date, event_type, direction, quantity, unit_price, total_value, source'
					)
					.eq('household_id', householdId)
					.in('asset_id', batch)
					.lte('event_date', snapshotDate)
					.order('id')
					.range(from, to)
			)
		]);
		const selected = new Set(batch);
		diffs.push(
			...reconcile(
				official.filter((p) => selected.has(p.asset_id)),
				snapshotDate,
				snapshots,
				events
			)
		);
	}
	return diffs;
}

export async function persistParsedB3File(
	householdId: string,
	ownerUserId: string,
	parsed: ParsedB3File,
	sourceFilename: string,
	snapshotDate: string | null
): Promise<PersistResult> {
	const failure = (errorMessage: string): PersistResult => ({
		importId: '',
		assetsCreated: 0,
		inserted: 0,
		skippedDuplicates: 0,
		reconciliation: [],
		errorMessage
	});
	const positions = parsed.kind === 'posicao';
	if (positions && !snapshotDate)
		return failure('Data do snapshot de posição não informada.');
	const rows = positions ? parsed.positions : parsed.events;
	try {
		const reconciliation =
			positions && snapshotDate
				? await reconcilePositions(
						householdId,
						ownerUserId,
						parsed.positions,
						snapshotDate
					)
				: [];
		const { data, error } = await supabaseAdmin.rpc('persist_b3_import', {
			p_household_id: householdId,
			p_user_id: ownerUserId,
			p_filename: sourceFilename,
			p_kind: parsed.kind,
			p_snapshot_date: positions ? snapshotDate : null,
			p_rows: rows
		});
		if (error || !data?.import_id)
			throw error ?? new Error('Missing B3 import result');
		return {
			importId: data.import_id,
			assetsCreated: data.assets_created,
			inserted: data.inserted,
			skippedDuplicates: rows.length - data.inserted,
			reconciliation
		};
	} catch (error) {
		return failure(logInternalError('investments/import-persist', error));
	}
}
