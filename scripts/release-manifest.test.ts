import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const loadManifest = () => createRequire(import.meta.url)('./release-manifest.cjs');
const required = ['pnpm-lock.yaml', 'packages/database/migrations/0020_restore_epoch.sql'];

describe('release source manifest', () => {
  it('detects a missing export and omitted required source', () => {
    const { validatePaths } = loadManifest();
    expect(() => validatePaths(required, required.slice(1), required)).toThrow(/export/);
    expect(() => validatePaths([], [], required)).toThrow(/required/);
    expect(() => validatePaths(required, [...required].reverse(), required)).not.toThrow();
  });

  it.each(['.env', 'apps/web/.env.production', 'dump.rdb', 'key.pem', 'apps/api-server/dist/index.js',
    'apps/web/.next/BUILD_ID', 'node_modules/pg/package.json'])('rejects %s', file => {
    const { validatePaths } = loadManifest();
    expect(() => validatePaths([file], [file], [])).toThrow(/unsafe/);
  });
});
