import type { FinancialTreatment } from '$lib/types/app';
import { isFinancialTreatment } from '$lib/server/financial-treatment';

// Sentinel used by the bulk-apply bar to leave a field untouched.
const KEEP = '__keep__';

function cleanName(value: FormDataEntryValue | null): string {
	return String(value ?? '')
		.trim()
		.replace(/\s+/g, ' ');
}

function cleanFilter(value: string | null | undefined): string {
	return String(value ?? '').trim();
}

function readSingleCategoryForm(formData: FormData) {
	const categoryId =
		cleanFilter(formData.get('category_id')?.toString()) || null;
	const subcategoryId = categoryId
		? cleanFilter(formData.get('subcategory_id')?.toString()) || null
		: null;
	return { categoryId, subcategoryId };
}

function readSingleTreatmentForm(formData: FormData) {
	const rawTreatment = cleanFilter(
		formData.get('financial_treatment_override')?.toString()
	);
	return {
		hasTreatmentOverride: formData.has('financial_treatment_override'),
		financialTreatmentOverride: isFinancialTreatment(rawTreatment)
			? rawTreatment
			: null
	};
}

function readSingleClassificationForm(formData: FormData) {
	return {
		transactionId: cleanFilter(formData.get('transaction_id')?.toString()),
		...readSingleCategoryForm(formData),
		ownerProfileId:
			cleanFilter(formData.get('owner_profile_id')?.toString()) || null,
		...readSingleTreatmentForm(formData),
		month: cleanFilter(formData.get('month')?.toString()),
		page: cleanFilter(formData.get('page')?.toString())
	};
}

type ExistingClassification = {
	category_id: string | null;
	subcategory_id: string | null;
	owner_profile_id: string | null;
	financial_treatment_override?: FinancialTreatment | null;
};

export type BulkClassificationSelection = {
	applyCategory: boolean;
	applyOwner: boolean;
	applyTreatment: boolean;
	categoryId: string | null | undefined;
	subcategoryId: string | null | undefined;
	ownerProfileId: string | null | undefined;
	financialTreatmentOverride: FinancialTreatment | null | undefined;
};

function bulkCategoryFields(
	formData: FormData,
	rawCategory: string,
	applyCategory: boolean
) {
	if (!applyCategory)
		return { categoryId: undefined, subcategoryId: undefined };
	const categoryId = rawCategory.trim() || null;
	return {
		categoryId,
		subcategoryId: categoryId
			? String(formData.get('subcategory_id') ?? '').trim() || null
			: null
	};
}

export function readBulkClassificationSelection(
	formData: FormData
): BulkClassificationSelection | { error: string } {
	const rawCategory = String(formData.get('category_id') ?? KEEP);
	const rawOwner = String(formData.get('owner_profile_id') ?? KEEP);
	const rawTreatment = String(
		formData.get('financial_treatment_override') ?? KEEP
	).trim();
	const applyCategory = rawCategory !== KEEP;
	const applyOwner = rawOwner !== KEEP;
	const applyTreatment = rawTreatment !== KEEP;
	const error = bulkSelectionError(
		applyCategory,
		applyOwner,
		applyTreatment,
		rawTreatment
	);
	if (error) return { error };

	const { categoryId, subcategoryId } = bulkCategoryFields(
		formData,
		rawCategory,
		applyCategory
	);
	return {
		applyCategory,
		applyOwner,
		applyTreatment,
		categoryId,
		subcategoryId,
		ownerProfileId: bulkOwnerValue(applyOwner, rawOwner),
		financialTreatmentOverride: bulkTreatmentValue(applyTreatment, rawTreatment)
	};
}

function bulkSelectionError(
	applyCategory: boolean,
	applyOwner: boolean,
	applyTreatment: boolean,
	rawTreatment: string
): string | null {
	if (!applyCategory && !applyOwner && !applyTreatment)
		return 'Escolha uma categoria ou atribuição para aplicar';
	if (
		applyTreatment &&
		rawTreatment !== '' &&
		!isFinancialTreatment(rawTreatment)
	)
		return 'Tratamento financeiro inválido';
	return null;
}

function bulkOwnerValue(applyOwner: boolean, rawOwner: string) {
	return applyOwner ? rawOwner.trim() || null : undefined;
}

function bulkTreatmentValue(
	applyTreatment: boolean,
	rawTreatment: string
): FinancialTreatment | null | undefined {
	return applyTreatment
		? ((rawTreatment || null) as FinancialTreatment | null)
		: undefined;
}

function nextBulkClassification(
	existing: ExistingClassification,
	selection: BulkClassificationSelection
): ExistingClassification {
	return {
		category_id: selection.applyCategory
			? (selection.categoryId ?? null)
			: existing.category_id,
		subcategory_id: selection.applyCategory
			? (selection.subcategoryId ?? null)
			: existing.subcategory_id,
		owner_profile_id: selection.applyOwner
			? (selection.ownerProfileId ?? null)
			: existing.owner_profile_id,
		financial_treatment_override: selection.applyTreatment
			? (selection.financialTreatmentOverride ?? null)
			: existing.financial_treatment_override
	};
}

export function hasClassificationChange(
	current: ExistingClassification,
	next: ExistingClassification
): boolean {
	return [
		current.category_id !== next.category_id,
		current.subcategory_id !== next.subcategory_id,
		current.owner_profile_id !== next.owner_profile_id,
		current.financial_treatment_override !== next.financial_treatment_override
	].some(Boolean);
}

export function singleClassificationPatch(
	formData: FormData,
	existing: ExistingClassification
) {
	const classification = readSingleClassificationForm(formData);
	const patch: Record<string, unknown> = {
		category_id: classification.categoryId,
		subcategory_id: classification.subcategoryId,
		owner_profile_id: classification.ownerProfileId,
		review_status: 'confirmed',
		updated_at: new Date().toISOString()
	};
	if (classification.hasTreatmentOverride) {
		patch.financial_treatment_override =
			classification.financialTreatmentOverride;
	}
	const next = {
		category_id: classification.categoryId,
		subcategory_id: classification.subcategoryId,
		owner_profile_id: classification.ownerProfileId,
		financial_treatment_override: classification.hasTreatmentOverride
			? classification.financialTreatmentOverride
			: existing.financial_treatment_override
	};
	return {
		classification,
		patch,
		changed: hasClassificationChange(existing, next)
	};
}

function bulkClassificationPatch(
	selection: BulkClassificationSelection,
	now: string
): Record<string, unknown> {
	const patch: Record<string, unknown> = {
		review_status: 'confirmed',
		updated_at: now
	};
	if (selection.applyCategory) {
		patch.category_id = selection.categoryId ?? null;
		patch.subcategory_id = selection.subcategoryId ?? null;
	}
	if (selection.applyOwner)
		patch.owner_profile_id = selection.ownerProfileId ?? null;
	if (selection.applyTreatment)
		patch.financial_treatment_override =
			selection.financialTreatmentOverride ?? null;
	return patch;
}

export function readClassificationRows(formData: FormData) {
	const transactionIds = formData
		.getAll('transaction_id')
		.map((value) => String(value).trim());
	const categoryIds = formData
		.getAll('category_id')
		.map((value) => String(value).trim() || null);
	const subcategoryIds = formData
		.getAll('subcategory_id')
		.map((value) => String(value).trim() || null);
	const ownerProfileIds = formData
		.getAll('owner_profile_id')
		.map((value) => String(value).trim() || null);
	const complete =
		transactionIds.length > 0 &&
		[categoryIds, subcategoryIds, ownerProfileIds].every(
			(values) => values.length === transactionIds.length
		);
	return complete
		? { transactionIds, categoryIds, subcategoryIds, ownerProfileIds }
		: null;
}

export function readNewSubcategoryForm(formData: FormData) {
	return {
		transactionId: cleanName(formData.get('transaction_id')),
		parentId: cleanName(formData.get('category_id')),
		name: cleanName(formData.get('new_subcategory_name')),
		ownerProfileId: cleanName(formData.get('owner_profile_id')) || null
	};
}

export function bulkRelationPatch(selection: BulkClassificationSelection) {
	return {
		category_id: selection.applyCategory ? selection.categoryId : undefined,
		subcategory_id: selection.applyCategory
			? selection.subcategoryId
			: undefined,
		owner_profile_id: selection.applyOwner
			? selection.ownerProfileId
			: undefined
	};
}

export function planBulkClassification(
	existing: ExistingClassification,
	selection: BulkClassificationSelection,
	now: string
) {
	const next = nextBulkClassification(existing, selection);
	if (!hasClassificationChange(existing, next)) return null;
	return {
		patch: bulkClassificationPatch(selection, now),
		ownerProfileId: next.owner_profile_id
	};
}
