import { z } from 'zod';

const token = z
	.string()
	.trim()
	.regex(/^\S+$/, 'Informe uma chave sem espaços.');
export const requiredKey = token;
export const optionalToken = z.preprocess(
	(value: string | undefined) => value?.trim() || undefined,
	token.optional()
);
export const signup = z
	.string()
	.trim()
	.toLowerCase()
	.pipe(z.enum(['true', 'false']))
	.optional();
export const origin = z
	.string()
	.trim()
	.refine((value) => {
		const url = URL.parse(value);
		return (
			url &&
			['http:', 'https:'].includes(url.protocol) &&
			!url.username &&
			!url.password &&
			url.pathname === '/' &&
			!url.search &&
			!url.hash
		);
	}, 'Informe uma origem HTTP ou HTTPS sem credenciais, caminho ou parâmetros.');
export const optionalOrigin = z.preprocess(
	(value: string | undefined) => value?.trim() || undefined,
	origin.optional()
);
