import { describe, expect, it } from 'vitest';
import {
	optionalOrigin,
	optionalToken,
	origin,
	requiredKey,
	signup
} from './env-schema';

describe('environment', () => {
	it('preserves explicit signup settings and the default only when absent', () => {
		expect(signup.parse(undefined)).toBeUndefined();
		expect(signup.parse(' FALSE ')).toBe('false');
		expect(signup.parse('true')).toBe('true');
		for (const value of ['', '0', 'flase'])
			expect(signup.safeParse(value).success).toBe(false);
	});
	it('accepts origins and rejects credentials or paths', () => {
		for (const value of ['http://localhost:5173', 'https://example.org/'])
			expect(origin.parse(value)).toBe(value);
		for (const value of [
			'',
			'https://user@example.org',
			'https://example.org/app',
			'file:///',
			'https://example.org/?a=b',
			'example.org'
		])
			expect(origin.safeParse(value).success).toBe(false);
		expect(optionalOrigin.parse('')).toBeUndefined();
	});
	it('distinguishes missing keys from disabled integrations and rejects embedded whitespace', () => {
		expect(requiredKey.safeParse(' ').success).toBe(false);
		expect(optionalToken.parse(' ')).toBeUndefined();
		expect(optionalToken.parse(' model/test ')).toBe('model/test');
		const result = optionalToken.safeParse('fake token');
		expect(result.success).toBe(false);
		expect(result.error?.message).not.toContain('fake token');
	});
});
