import { z } from 'zod';

// The one place the environment is read. Everything else is handed a Config.
const envSchema = z.object({
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgres://kerbwise:kerbwise@localhost:5433/kerbwise'),
  // No default on purpose: a secret in the source is a secret in the history.
  WEBHOOK_SECRET: z.string().min(1),
  // Opens Dele's review page. Long enough that guessing it is not a plan.
  ADMIN_TOKEN: z.string().min(8),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

export interface Config {
  databaseUrl: string;
  webhookSecret: string;
  adminToken: string;
  port: number;
  logLevel: z.infer<typeof envSchema>['LOG_LEVEL'];
}

export function parseConfig(env: Record<string, string | undefined>): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(
      `Bad settings (${problems}). Copy .env.example to .env.local.`,
    );
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    webhookSecret: e.WEBHOOK_SECRET,
    adminToken: e.ADMIN_TOKEN,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
  };
}

export function getConfig(): Config {
  return parseConfig(process.env);
}
