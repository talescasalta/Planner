import { expect, it } from 'vitest';
import { isEditing, isImportPage } from './update-notice';

it('protects uploads and write forms but ignores navigation filters', () => {
	expect(isEditing({ type: 'select-one', form: null })).toBe(false);
	expect(isEditing({ form: { method: 'get' } })).toBe(false);
	expect(isEditing({ form: { method: 'POST' } })).toBe(true);
	expect(isEditing({ type: 'file' })).toBe(true);
});
it('keeps the reload shortcut away from multi-step imports', () => {
	for (const route of [
		'imports',
		'investments/import',
		'investments/funds',
		'investments/exterior'
	])
		expect(isImportPage('/app/' + route)).toBe(true);
	expect(isImportPage('/app/investments')).toBe(false);
});
