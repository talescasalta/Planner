import { expect, it } from 'vitest';
import { appendFilters, readFilters } from './filters';

it('forwards active edit filters and restores them in the list', () => {
	const form = new FormData();
	form.set('source_type_filter', 'all');
	form.set('account_filter', '__none__');
	form.set('category_id_filter', '  category-a  ');
	form.set('subcategory_id_filter', '');
	form.set('status_filter', 'needs_review');
	form.set('direction_filter', 'out');
	form.set('flow_filter', 'expense');
	form.set('sort_filter', 'amount_desc');
	form.set('q_filter', '  Mercado & Feira  ');
	const url = new URL(
		'https://planner.example/app/transactions?month=2026-12&page=1'
	);

	appendFilters(url.searchParams, form);

	expect(Object.fromEntries(url.searchParams)).toEqual({
		month: '2026-12',
		page: '1',
		account: '__none__',
		category_id: 'category-a',
		status: 'needs_review',
		direction: 'out',
		flow: 'expense',
		sort: 'amount_desc',
		q: 'Mercado & Feira'
	});
	expect(readFilters(url)).toMatchObject({
		sourceType: 'all',
		account: '__none__',
		categoryId: 'category-a',
		subcategoryId: '',
		status: 'needs_review',
		direction: 'out',
		flow: 'expense',
		sort: 'amount_desc',
		q: 'Mercado & Feira'
	});
});
