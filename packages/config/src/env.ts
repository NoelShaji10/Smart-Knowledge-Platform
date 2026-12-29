import { z } from 'zod';
import dotenv from 'dotenv';
import path from 'path';
import { isIP } from 'node:net';
import crypto from 'crypto';

// Production entrypoints receive only the credentials injected into that process.
if (process.env.NODE_ENV !== 'production') {
  dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
  dotenv.config({ path: '.env' });
}
if (process.env.NODE_ENV !== 'production' && !process.env.DATABASE_URL) {
  dotenv.config({ path: path.resolve(__dirname, '../../../.env.test') });
  dotenv.config({ path: '.env.test' });
}

export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.string().default('3000'),
  COLLAB_INSTANCE_ID: z.string().optional(),
  COLLAB_PEERS: z.string().optional(),
  COLLAB_PORT: z.string().default('3001'),
  COLLAB_INTERNAL_HOST: z.string().refine(privateAddress, 'Expected a loopback or private IP').default('127.0.0.1'),
  COLLAB_INTERNAL_PORT: z.coerce.number().int().min(0).max(65535).default(3003),
  COLLAB_INTERNAL_URL: z.string().optional(),
  DATABASE_URL: z.string().url().default('postgres://knowledge_app:knowledge_app@localhost:5432/knowledge'),
  MIGRATION_DATABASE_URL: z.string().url().default('postgres://app:app@localhost:5432/knowledge'),
  REDIS_URL: z.string().url().default('redis://localhost:6379'),
  QDRANT_URL: z.string().url().default('http://localhost:6333'),
  MINIO_ENDPOINT: z.string().url().default('http://localhost:9000'),
  MINIO_ACCESS_KEY: z.string().min(1).default('minioadmin'),
  MINIO_SECRET_KEY: z.string().min(1).default('minioadmin'),
  LITELLM_URL: z.string().url().default('http://localhost:4000'),
  JWT_SECRET: z.string().min(8).default('test-secret-jwt-key-min-8-chars'),
  JWT_ACCESS_EXPIRY: z.string().default('1h'),
  JWT_REFRESH_EXPIRY_DAYS: z.coerce.number().default(7),
  ARGON2_TIME_COST: z.coerce.number().default(3),
  ARGON2_MEMORY_COST: z.coerce.number().default(65536),
  ARGON2_PARALLELISM: z.coerce.number().default(1),
  RATE_LIMIT_REGISTER: z.coerce.number().default(5),
  RATE_LIMIT_LOGIN: z.coerce.number().default(10),
  RATE_LIMIT_REFRESH: z.coerce.number().default(30),
  RATE_LIMIT_WS_TICKET: z.coerce.number().default(30),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().default(60),
  SNAPSHOT_DEBOUNCE_MS: z.coerce.number().default(2000),
  INTERNAL_SERVICE_KEY: z.string().min(8).default('internal-service-secret-key-min-8-chars'),

  // Email & Delivery Configuration
  EMAIL_PROVIDER: z.enum(['mock', 'smtp']).optional(),
  EMAIL_FROM: z.string().email().default('no-reply@knowledgeplatform.local'),
  WEB_APP_URL: z.string().url().default('http://localhost:3000'),
  TRUSTED_PROXY_IP: z.string().refine(privateAddress, 'Use a single private proxy IP').optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_SECURE: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
  EMAIL_ENCRYPTION_KEY: z.string().optional(),
  EMAIL_ENCRYPTION_KEY_ID: z.string().min(1).default('v1'),
  EMAIL_PREVIOUS_ENCRYPTION_KEYS: z.string().optional(),
});

const STRICT_HEX_KEY_REGEX = /^[0-9a-fA-F]{64}$/;
const STRICT_BASE64_KEY_REGEX = /^[A-Za-z0-9+/]{43}=$/;
const DEV_DEFAULT_KEY_BUF = Buffer.from('01234567890123456789012345678901');
const DEV_DEFAULT_ENCRYPTION_KEY = DEV_DEFAULT_KEY_BUF.toString('base64');

export function decodeStrict32ByteKey(rawInput: string): Buffer | null {
  const raw = rawInput.trim();
  if (STRICT_HEX_KEY_REGEX.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  if (STRICT_BASE64_KEY_REGEX.test(raw)) {
    const buf = Buffer.from(raw, 'base64');
    return buf.length === 32 ? buf : null;
  }
  return null;
}

function privateAddress(host: string): boolean {
  if (isIP(host) === 6) return host === '::1' || /^f[cd]/i.test(host);
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function privateOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && url.port !== '0' &&
      (value === url.origin || value === url.origin + '/') &&
      privateAddress(url.hostname.replace(/^\[|\]$/g, ''));
  } catch {
    return false;
  }
}

// Operators supply independent random material. Encoding checks cannot establish entropy.
function productionSecret(value: string): Buffer | undefined {
  const hex = /^[\da-f]+$/i.test(value);
  const bytes = Buffer.from(value, hex ? 'hex' : 'base64');
  if (bytes.length < 32 || bytes.toString(hex ? 'hex' : 'base64') !== (hex ? value.toLowerCase() : value)) return;
  if (bytes.equals(DEV_DEFAULT_KEY_BUF) || new Set(bytes).size < 8 ||
      ['dev-secret-jwt-key-do-not-use-in-production', 'internal-service-secret-key-min-8-chars']
        .includes(bytes.toString())) return;
  return bytes;
}

type Runtime = 'api-server' | 'collab-server' | 'workers';
const schemaFor = (role?: Runtime) => baseEnvSchema
  .transform((data) => {
    // In production, default to 'smtp' if not set; in dev/test default to 'mock'
    const provider = data.EMAIL_PROVIDER ?? (data.NODE_ENV === 'production' ? 'smtp' : 'mock');
    const encryptionKey =
      data.EMAIL_ENCRYPTION_KEY ??
      (data.NODE_ENV === 'production' ? undefined : DEV_DEFAULT_ENCRYPTION_KEY);

    return {
      ...data,
      COLLAB_INTERNAL_URL: (data.COLLAB_INTERNAL_URL ?? `http://127.0.0.1:${data.COLLAB_INTERNAL_PORT}`).replace(/\/$/, ''),
      EMAIL_PROVIDER: provider as 'mock' | 'smtp',
      EMAIL_ENCRYPTION_KEY: encryptionKey,
    };
  })
  .superRefine((data, ctx) => {
    if (!privateOrigin(data.COLLAB_INTERNAL_URL) &&
        !(data.NODE_ENV === 'test' && data.COLLAB_INTERNAL_URL === 'http://127.0.0.1:0')) {
      ctx.addIssue({ code: 'custom', path: ['COLLAB_INTERNAL_URL'], message: 'Expected a private HTTP(S) origin' });
    }
    if (data.NODE_ENV !== 'test' && data.COLLAB_INTERNAL_PORT === 0) {
      ctx.addIssue({ code: 'custom', path: ['COLLAB_INTERNAL_PORT'], message: 'Expected a fixed private port' });
    }
    if (data.NODE_ENV === 'production') {
      const jwt = productionSecret(data.JWT_SECRET);
      const service = productionSecret(data.INTERNAL_SERVICE_KEY);
      for (const [field, key] of [['JWT_SECRET', jwt], ['INTERNAL_SERVICE_KEY', service]] as const) {
        if (role && role !== 'api-server' && field === 'JWT_SECRET') continue;
        if (role === 'workers' && field === 'INTERNAL_SERVICE_KEY') continue;
        if (!key) ctx.addIssue({ code: 'custom', path: [field],
          message: 'Supply at least 32 random bytes encoded as hex or base64' });
      }
      if (jwt && service && jwt.equals(service)) {
        ctx.addIssue({ code: 'custom', path: ['INTERNAL_SERVICE_KEY'], message: 'Use independent production secrets' });
      }
    }

    // 1. Validate WEB_APP_URL protocol and credentials
    try {
      const parsedUrl = new URL(data.WEB_APP_URL);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['WEB_APP_URL'],
          message: 'WEB_APP_URL must use http or https protocol',
        });
      }
      if (parsedUrl.username || parsedUrl.password) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['WEB_APP_URL'],
          message: 'WEB_APP_URL must not contain embedded username or password credentials',
        });
      }
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['WEB_APP_URL'],
        message: 'WEB_APP_URL must be a valid absolute URL',
      });
    }

    // 2. Production configuration cannot silently select mock delivery or run with mock delivery
    if (data.NODE_ENV === 'production' && data.EMAIL_PROVIDER === 'mock') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EMAIL_PROVIDER'],
        message: 'EMAIL_PROVIDER cannot be set to mock in production environment',
      });
    }

    // 3. SMTP configuration validation
    if (data.EMAIL_PROVIDER === 'smtp' && role !== 'collab-server') {
      if (!data.SMTP_HOST || data.SMTP_HOST.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SMTP_HOST'],
          message: 'SMTP_HOST is required when EMAIL_PROVIDER is "smtp"',
        });
      }

      if (data.NODE_ENV === 'production') {
        if (!data.SMTP_USER || data.SMTP_USER.trim().length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['SMTP_USER'],
            message: 'SMTP_USER is required in production when EMAIL_PROVIDER is "smtp"',
          });
        }
        if (!data.SMTP_PASS || data.SMTP_PASS.trim().length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['SMTP_PASS'],
            message: 'SMTP_PASS is required in production when EMAIL_PROVIDER is "smtp"',
          });
        }
      }
    }

    // 4. Token payload encryption key validation
    if (data.NODE_ENV === 'production') {
      if (role !== 'collab-server' && !data.EMAIL_ENCRYPTION_KEY?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['EMAIL_ENCRYPTION_KEY'],
          message: 'EMAIL_ENCRYPTION_KEY is required in production environment',
        });
      }
    }

    if (data.EMAIL_ENCRYPTION_KEY) {
      const decodedKey = decodeStrict32ByteKey(data.EMAIL_ENCRYPTION_KEY);
      if (!decodedKey) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['EMAIL_ENCRYPTION_KEY'],
          message:
            'EMAIL_ENCRYPTION_KEY must decode to exactly 32 bytes and be strictly-encoded (44-character base64 with "=" padding or 64-character hex)',
        });
      } else if (
        data.NODE_ENV === 'production' &&
        crypto.timingSafeEqual(decodedKey, DEV_DEFAULT_KEY_BUF)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['EMAIL_ENCRYPTION_KEY'],
          message: 'EMAIL_ENCRYPTION_KEY cannot use default development key in production',
        });
      }
    }

    // 5. Previous encryption keys ring validation (for zero-downtime key rotation)
    if (data.EMAIL_PREVIOUS_ENCRYPTION_KEYS) {
      try {
        const parsed = JSON.parse(data.EMAIL_PREVIOUS_ENCRYPTION_KEYS);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['EMAIL_PREVIOUS_ENCRYPTION_KEYS'],
            message: 'EMAIL_PREVIOUS_ENCRYPTION_KEYS must be a JSON object mapping key IDs to key strings',
          });
        } else {
          for (const [keyId, keyVal] of Object.entries(parsed)) {
            if (typeof keyVal !== 'string' || !decodeStrict32ByteKey(keyVal)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['EMAIL_PREVIOUS_ENCRYPTION_KEYS'],
                message: `Previous encryption key for id "${keyId}" is not a valid strictly-encoded 32-byte key`,
              });
            }
          }
        }
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['EMAIL_PREVIOUS_ENCRYPTION_KEYS'],
          message: 'EMAIL_PREVIOUS_ENCRYPTION_KEYS must be a valid JSON string',
        });
      }
    }
  });

export const envSchema = schemaFor();
export type Env = z.infer<typeof envSchema>;
const schemas = {
  'api-server': schemaFor('api-server'),
  'collab-server': schemaFor('collab-server'),
  workers: schemaFor('workers'),
};
let runtime: Runtime | undefined;

export function runtimeEnvironment(role: Runtime, source: NodeJS.ProcessEnv): Env {
  if (source.NODE_ENV !== 'production') return parseEnv(source);
  const required = ['DATABASE_URL', 'WEB_APP_URL'];
  if (role !== 'workers') required.push('REDIS_URL', 'MINIO_ENDPOINT', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY');
  for (const name of required) {
    if (!source[name]?.trim()) throw new Error('Missing production setting ' + name);
  }
  if (source.MIGRATION_DATABASE_URL || source.COLLAB_PEERS || source.COLLAB_INSTANCE_ID) {
    throw new Error('Migration credentials and distributed mode are unavailable in this release');
  }
  const env = schemas[role].parse(source);
  const origin = new URL(env.WEB_APP_URL);
  if (origin.protocol !== 'https:' || origin.origin !== env.WEB_APP_URL) throw new Error('Expected HTTPS web origin');
  const db = new URL(env.DATABASE_URL);
  if (db.username !== 'knowledge_app' || !db.password || db.password === 'knowledge_app') {
    throw new Error('Expected dedicated PostgreSQL runtime credentials');
  }
  if (role !== 'workers' && [env.MINIO_ACCESS_KEY, env.MINIO_SECRET_KEY].includes('minioadmin')) {
    throw new Error('Default storage credentials are forbidden');
  }
  return { ...env, MIGRATION_DATABASE_URL: '',
    JWT_SECRET: role === 'api-server' ? env.JWT_SECRET : '',
    INTERNAL_SERVICE_KEY: role === 'workers' ? '' : env.INTERNAL_SERVICE_KEY };
}

// Selected by the compiled process entrypoint before importing routes.
export function initializeRuntime(role: Runtime) {
  if (runtime && role !== runtime) throw new Error('Conflicting process roles');
  runtimeEnvironment(role, process.env);
  runtime = role;
}

export function parseEnv(customEnv?: Record<string, string | undefined>): Env {
  const source = customEnv || process.env;
  return envSchema.parse(source);
}

export function getEnv(): Env {
  return runtime ? runtimeEnvironment(runtime, process.env) : parseEnv();
}
