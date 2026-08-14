import { z } from 'zod';

/**
 * Every external ID lives here as an env var — migrating the Meta WABA later is
 * a config change, never a code change.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().default(3333),
  TZ: z.string().default('America/Santo_Domingo'),

  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),

  JWT_SECRET: z.string().min(16),
  JWT_EXPIRES_IN: z.string().default('7d'),

  WHATSAPP_PHONE_NUMBER_ID: z.string().default(''),
  WHATSAPP_BUSINESS_ACCOUNT_ID: z.string().default(''),
  WHATSAPP_ACCESS_TOKEN: z.string().default(''),
  WHATSAPP_VERIFY_TOKEN: z.string().default('ecp-verify-token'),
  WHATSAPP_APP_SECRET: z.string().default(''),
  WHATSAPP_GRAPH_VERSION: z.string().default('v21.0'),

  // Airbnb public availability fallback. The query hash is pinned to a
  // deployed frontend build and rotates without notice, so it lives here:
  // when it breaks, it is a config change rather than a redeploy.
  /// Cron for the calendar sweep. Empty disables scheduling entirely.
  CALENDAR_SYNC_CRON: z.string().default('17 * * * *'),

  AIRBNB_API_KEY: z.string().default(''),
  AIRBNB_PDP_QUERY_HASH: z.string().default(''),
  AIRBNB_USER_AGENT: z.string().default(''),

  S3_ENDPOINT: z.string().default(''),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('ecp-media'),
  S3_ACCESS_KEY_ID: z.string().default(''),
  S3_SECRET_ACCESS_KEY: z.string().default(''),
  S3_FORCE_PATH_STYLE: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return parsed.data;
}
