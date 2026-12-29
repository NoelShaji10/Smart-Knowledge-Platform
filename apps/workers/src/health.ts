import { ready } from '@knowledge/config';
import { checkJobsHealth } from '@knowledge/jobs';
import { checkDatabaseHealth } from '@knowledge/database';

let initialized = false;

export function setWorkersInitialized(value: boolean) {
  initialized = value;
}

export async function checkWorkersHealth() {
  return { healthy: initialized && await ready(checkJobsHealth, checkDatabaseHealth) && initialized };
}
