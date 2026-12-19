import { defineEnvVars } from '@sveltejs/kit/env';
import {
	optionalOrigin,
	optionalToken,
	origin,
	requiredKey,
	signup
} from './env-schema';

export const variables = defineEnvVars({
	PUBLIC_SUPABASE_URL: { public: true, static: true, schema: origin },
	PUBLIC_SUPABASE_ANON_KEY: { public: true, static: true, schema: requiredKey },
	PUBLIC_APP_URL: { public: true, schema: optionalOrigin },
	SUPABASE_SECRET_KEY: { static: true, schema: requiredKey },
	CRON_SECRET: { schema: optionalToken },
	SIGNUP_ENABLED: { schema: signup },
	OPENAI_API_KEY: { schema: optionalToken },
	OPENROUTER_API_KEY: { schema: optionalToken },
	LLM_MODEL: { schema: optionalToken }
});
