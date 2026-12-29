#!/usr/bin/env bash
set -euo pipefail

# Only the local development and CI databases are supported by this script.
node -e "
  const fs = require('node:fs');
  if (fs.existsSync('.env')) process.loadEnvFile('.env');
  const url = new URL(process.env.MIGRATION_DATABASE_URL);
  if (!['localhost','127.0.0.1'].includes(url.hostname) || url.port !== '5433' ||
      !['/knowledge','/knowledge_test'].includes(url.pathname) || url.search || url.hash ||
      (process.env.CI && url.pathname !== '/knowledge_test')) throw Error('Unexpected migration target');
"
docker compose up -d --wait --wait-timeout 90 postgres redis minio
pnpm --filter @knowledge/database... --filter @knowledge/jobs... run build
pnpm db:migrate
(cd apps/api-server && node - < ../../scripts/bootstrap-jobs.cjs)
