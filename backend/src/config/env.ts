import 'dotenv/config';
import { z } from 'zod';

/**
 * Centralised, validated configuration. The process refuses to start with an
 * invalid environment (e.g. a weak JWT secret in production).
 */
const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(5000),
    MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/twiggy?replicaSet=rs0'),
    JWT_SECRET: z.string().min(16).default('dev-only-insecure-secret-change-me'),
    JWT_EXPIRES_IN: z.string().default('7d'),
    CORS_ORIGINS: z.string().default('http://localhost:4000'),
    PUBLIC_BASE_URL: z.string().default('http://localhost:5000'),

    // auto = the first configured of Gemini → Groq → OpenRouter, else the deterministic rule-based provider
    LLM_PROVIDER: z.enum(['auto', 'gemini', 'groq', 'openrouter', 'rule-based']).default('auto'),
    GROQ_API_KEY: z.string().optional(),
    GROQ_MODEL: z.string().default('openai/gpt-oss-120b'),
    OPENROUTER_API_KEY: z.string().optional(),
    OPENROUTER_MODEL: z.string().default('meta-llama/llama-3.3-70b-instruct'),
    // USD per million tokens for Groq/OpenRouter cost reporting (check your provider's pricing page; 0 = not reported)
    LLM_PRICE_INPUT_PER_MTOK: z.coerce.number().nonnegative().default(0),
    LLM_PRICE_OUTPUT_PER_MTOK: z.coerce.number().nonnegative().default(0),
    // If the LLM call fails (network, quota, bad key), answer that turn with the rule-based provider instead.
    LLM_FALLBACK_TO_RULES: bool.default(true),
    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
    GEMINI_PRICE_INPUT_PER_MTOK: z.coerce.number().nonnegative().default(0.3),
    GEMINI_PRICE_OUTPUT_PER_MTOK: z.coerce.number().nonnegative().default(2.5),
    AGENT_MAX_STEPS: z.coerce.number().int().positive().default(12),

    CONFIRMATION_TTL_SECONDS: z.coerce.number().int().positive().default(600),
    HIGH_VALUE_THRESHOLD: z.coerce.number().positive().default(2000),
    ALLERGEN_UNKNOWN_POLICY: z.enum(['acknowledge', 'strict']).default('acknowledge'),

    DELIVERY_FEE_BASE: z.coerce.number().nonnegative().default(20),
    DELIVERY_FEE_PER_KM: z.coerce.number().nonnegative().default(6),
    DELIVERY_FEE_FREE_KM: z.coerce.number().nonnegative().default(2),
    PLATFORM_FEE: z.coerce.number().nonnegative().default(5),
    PACKAGING_FEE: z.coerce.number().nonnegative().default(10),
    GST_RATE: z.coerce.number().min(0).max(1).default(0.05),
    TRAVEL_MIN_PER_KM: z.coerce.number().positive().default(3),
    DISPATCH_BUFFER_MIN: z.coerce.number().nonnegative().default(5),

    ORDER_SIM_ENABLED: bool.default(true),
    // Payments: no live gateway is integrated. Demo mode simulates PhonePe / GPay / Paytm / UPI QR (no money moves).
    // Default: on outside production, off in production (then only Cash on Delivery is offered).
    PAYMENT_DEMO_MODE: bool.optional(),
    PAYMENT_TIMEOUT_MINUTES: z.coerce.number().int().positive().default(15),
    ORDER_SIM_SPEEDUP: z.coerce.number().positive().default(10),
    ORDER_SIM_TICK_MS: z.coerce.number().int().positive().default(5000),

    // Google Maps Platform (all optional; the app falls back gracefully when unset)
    GOOGLE_MAPS_API_KEY: z.string().optional(),
    GOOGLE_ROUTES_ENABLED: bool.default(true),
    // OpenStreetMap Nominatim geocoding fallback when no Google key is configured
    NOMINATIM_ENABLED: bool.default(true),

    // Phone OTP login. Without an SMS provider, OTP_DEV_MODE shows the code on screen (labelled, no SMS sent).
    OTP_DEV_MODE: bool.optional(),
    TWILIO_ACCOUNT_SID: z.string().optional(),
    TWILIO_AUTH_TOKEN: z.string().optional(),
    TWILIO_FROM: z.string().optional(),

    // Email + password accounts. Emails (verification, password reset) go out over SMTP when SMTP_HOST is set.
    // Without SMTP, EMAIL_DEV_MODE (default on outside production) returns the link in the API response and shows it
    // on screen, labelled "Development mode — no email was sent". With neither, verification/reset are unavailable.
    APP_BASE_URL: z.string().default('http://localhost:4000'),
    REQUIRE_EMAIL_VERIFICATION: bool.default(false),
    EMAIL_DEV_MODE: bool.optional(),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: bool.default(false),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    EMAIL_FROM: z.string().default('Twiggy <no-reply@twiggy.local>'),

    // Kitchen FIFO queue: simulated handling time per order (ms). Orders are accepted one at a time, in order.
    KITCHEN_QUEUE_PROCESS_MS: z.coerce.number().int().min(0).max(60000).optional(),
    // Kitchen queue mode: auto = one worker accepts orders as they arrive; manual = an operator dequeues them
    // (POST /api/admin/queue/dequeue). Both are strict FIFO.
    KITCHEN_QUEUE_MODE: z.enum(['auto', 'manual']).default('auto'),

    EVAL_TOKEN_ENABLED: bool.default(true),
    ADMIN_API_KEY: z.string().optional(),
    RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(300),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      if (env.JWT_SECRET.length < 32 || env.JWT_SECRET.startsWith('dev-only')) {
        ctx.addIssue({ code: 'custom', path: ['JWT_SECRET'], message: 'JWT_SECRET must be a random string of >= 32 chars in production' });
      }
      if (env.LLM_PROVIDER === 'groq' && !env.GROQ_API_KEY) ctx.addIssue({ code: 'custom', path: ['GROQ_API_KEY'], message: 'GROQ_API_KEY is required when LLM_PROVIDER=groq' });
      if (env.LLM_PROVIDER === 'openrouter' && !env.OPENROUTER_API_KEY) ctx.addIssue({ code: 'custom', path: ['OPENROUTER_API_KEY'], message: 'OPENROUTER_API_KEY is required when LLM_PROVIDER=openrouter' });
      if (env.LLM_PROVIDER === 'gemini' && !env.GEMINI_API_KEY) {
        ctx.addIssue({ code: 'custom', path: ['GEMINI_API_KEY'], message: 'GEMINI_API_KEY is required when LLM_PROVIDER=gemini' });
      }
    }
  });

export type Env = z.infer<typeof EnvSchema>;

function load(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    // eslint-disable-next-line no-console
    console.error(`Invalid environment configuration:\n${msg}`);
    process.exit(1);
  }
  return parsed.data;
}

export const env: Env = load();

export type LlmProviderName = 'gemini' | 'groq' | 'openrouter' | 'rule-based';
export function resolvedLlmProvider(): LlmProviderName {
  if (env.LLM_PROVIDER === 'auto') return env.GEMINI_API_KEY ? 'gemini' : env.GROQ_API_KEY ? 'groq' : env.OPENROUTER_API_KEY ? 'openrouter' : 'rule-based';
  return env.LLM_PROVIDER;
}
