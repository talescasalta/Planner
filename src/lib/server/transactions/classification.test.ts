import { describe, expect, it } from 'vitest';
import {
	bulkRelationPatch,
	planBulkClassification,
	readBulkClassificationSelection,
	singleClassificationPatch
} from './classification';

const existing = {
	category_id: 'category-a',
	subcategory_id: 'subcategory-a',
	owner_profile_id: 'profile-a',
	financial_treatment_override: 'transfer' as const
};

function form(fields: Record<string, string>) {
	const data = new FormData();
	for (const [name, value] of Object.entries(fields)) data.set(name, value);
	return data;
}

describe('single transaction classification', () => {
	it('retains the current treatment when the form omits it and clears it on request', () => {
		const fields = {
			category_id: 'category-a',
			subcategory_id: 'subcategory-a',
			owner_profile_id: 'profile-a'
		};
		const unchanged = singleClassificationPatch(form(fields), existing);
		const cleared = singleClassificationPatch(
			form({ ...fields, financial_treatment_override: '' }),
			existing
		);

		expect(unchanged.changed).toBe(false);
		expect(unchanged.patch).not.toHaveProperty('financial_treatment_override');
		expect(cleared.changed).toBe(true);
		expect(cleared.patch).toHaveProperty('financial_treatment_override', null);
	});
});

describe('bulk transaction classification', () => {
	it('clears category and subcategory while preserving omitted fields', () => {
		const selection = readBulkClassificationSelection(
			form({ category_id: ' ', subcategory_id: 'unrelated-subcategory' })
		);
		if ('error' in selection) throw new Error(selection.error);
		const now = '2026-12-19T12:00:00Z';

		expect(bulkRelationPatch(selection)).toEqual({
			category_id: null,
			subcategory_id: null,
			owner_profile_id: undefined
		});
		expect(planBulkClassification(existing, selection, now)).toEqual({
			ownerProfileId: 'profile-a',
			patch: {
				category_id: null,
				subcategory_id: null,
				review_status: 'confirmed',
				updated_at: now
			}
		});
		expect(
			planBulkClassification(
				{ ...existing, category_id: null, subcategory_id: null },
				selection,
				now
			)
		).toBeNull();
	});
});
