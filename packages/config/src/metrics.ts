import { logger } from './logger';

// Fixed dimensions only. Never retain examples, IDs, URLs, errors or request labels.
const names = [
  'httpOk','httpClientError','httpServerError','httpMs','ticketDenied',
  'wsOpened','wsClosed','wsRejected','frameDenied','dispatchRejected','dispatchMs',
  'publishOk','publishFailed','publishMs','saveRetry','saveAckMs','isolated','drainBlocked','drainMs',
  'leaseCheck','leaseError','epochDrop','candidateSaved','candidateFailed',
  'queueUnconfirmed','workerOk','workerFailed','workerMs','sweep','claimed','manualReview',
  'transactionStartMs','propagationMs','redisMs','redisFailed',
  'poolBusy','poolIdle','poolWaiting','rooms','dirty','retrying','blocked','oldestDirtyMs',
  'rssBytes','heapBytes','loopDelayMs','openSockets',
] as const;
type Signal = typeof names[number];
type Summary = { count: number; total: number; last: number; max: number };
const allowed = new Set<string>(names);
const samples = new Map<Signal, Summary>();

export function observe(name: Signal, value = 1) {
  if (!allowed.has(name) || !Number.isFinite(value) || value < 0) return;
  const previous = samples.get(name);
  samples.set(name, {
    count: (previous?.count ?? 0) + 1,
    total: (previous?.total ?? 0) + value,
    last: value,
    max: Math.max(previous?.max ?? 0, value),
  });
}

export function signalSnapshot(): Partial<Record<Signal, Summary>> {
  return Object.fromEntries(Array.from(samples, ([key, value]) => [key, { ...value }]));
}

// Only the service entrypoints start reporting. No public diagnostics route.
export function reportSignals(service: 'api' | 'collab' | 'workers', sample: () => void) {
  let last = performance.now();
  const report = () => {
    try {
      const memory = process.memoryUsage();
      observe('rssBytes', memory.rss);
      observe('heapBytes', memory.heapUsed);
      sample();
      logger.info('Service signals', { service, signals: signalSnapshot() });
      samples.clear();
    } catch { /* Diagnostics must not interrupt admission or shutdown. */ }
  };
  const timer = setInterval(() => {
    const now = performance.now();
    observe('loopDelayMs', Math.max(0, now - last - 15000));
    last = now;
    report();
  }, 15000);
  timer.unref();
  report();
  return () => { clearInterval(timer); report(); };
}
