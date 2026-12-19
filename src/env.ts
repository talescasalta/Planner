import { defineEnvVars } from '@sveltejs/kit/env';

const optional = (value: string | undefined) => value;

export const variables = defineEnvVars({
	PUBLIC_SUPABASE_URL: { public: true, static: true },
	PUBLIC_SUPABASE_ANON_KEY: { public: true, static: true },
	PUBLIC_APP_URL: { public: true, schema: optional },
	SUPABASE_SECRET_KEY: { static: true },
	CRON_SECRET: { schema: optional },
	SIGNUP_ENABLED: { schema: optional },
	OPENAI_API_KEY: { schema: optional },
	OPENROUTER_API_KEY: { schema: optional },
	LLM_MODEL: { schema: optional }
});
