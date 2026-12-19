import { describe, expect, it } from 'vitest';
import type { Transaction } from '$lib/types/app';
import {
	activeFilterChips,
	activeFilterCount,
	filtersButtonLabel,
	reviewNote,
	suggestionLabel,
	transactionsHref
} from './view';

const filters = {
	sourceType: 'bank_account',
	account: '__none__',
	profileId: '',
	categoryId: 'cat',
	subcategoryId: 'sub',
	status: 'needs_review',
	direction: 'all',
	flow: 'all',
	sort: 'amount_desc',
	q: 'Pix & saldo'
};

describe('transaction view', () => {
	it('preserves filters while clearing dependent selections and resetting pagination', () => {
		const href = (overrides = {}) =>
			transactionsHref('2026-09', filters, 3, overrides);
		const chips = activeFilterChips(
			filters,
			[],
			[
				{ id: 'cat', name: 'Casa' },
				{ id: 'sub', name: 'Água' }
			],
			href
		);
		const category = chips.find((chip) => chip.key === 'category')!;
		const params = new URL(category.href, 'https://example.test').searchParams;
		expect(category.label).toBe('Casa');
		expect(params.has('category_id')).toBe(false);
		expect(params.has('subcategory_id')).toBe(false);
		expect(params.has('page')).toBe(false);
		expect(params.get('q')).toBe('Pix & saldo');
		expect(params.get('account')).toBe('__none__');
		expect(activeFilterCount(filters)).toBe(5);
		expect(filtersButtonLabel(filters)).toBe('Filtros (5)');
	});

	it('only shows review notes for the corresponding status', () => {
		const tx = {
			review_status: 'ignored',
			classification_suggestion: {
				type: 'ignored',
				reason_code: 'possible_duplicate',
				ignored_reason: 'possible_duplicate',
				duplicate_description: 'Compra',
				duplicate_date: '2026-09-01'
			}
		} as Transaction;
		expect(reviewNote(tx)).toBe('Possível duplicata de "Compra" (2026-09-01)');
		expect(reviewNote({ ...tx, review_status: 'confirmed' })).toBeNull();
		const transfer = {
			...tx,
			review_status: 'needs_review',
			classification_suggestion: {
				reason_code: 'transfer_pair',
				pair_id: 'a',
				pair_description: 'Pix',
				pair_account: 'Conta'
			}
		} as Transaction;
		expect(reviewNote(transfer)).toContain('em Conta');
		expect(reviewNote({ ...transfer, review_status: 'confirmed' })).toBeNull();
	});

	it('labels only suggested classifications', () => {
		const tx = {
			classification_display_source: 'suggestion',
			category_display_name: 'Casa',
			subcategory_display_name: 'Água'
		} as Transaction;
		expect(suggestionLabel(tx)).toBe('Casa · Água');
		expect(
			suggestionLabel({ ...tx, classification_display_source: 'saved' })
		).toBeNull();
	});
});
