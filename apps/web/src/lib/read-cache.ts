import type { DocumentResponse } from './api';
import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';

export type Scope = { account: string; workspace?: string; document?: string };
export type ReadScope = Required<Scope>;
type Grant = { metadata?: DocumentResponse; scope: ReadScope; expires: number; timer: ReturnType<typeof setTimeout>; bytes?: Uint8Array };
const inventory = 'knowledge:read:';
const signal = 'knowledge:invalidate';
const accountKey = 'knowledge:account';
const grants = new Map<string, Grant>();
const deleting = new Set<string>();
const listeners = new Set<(scope: Scope) => void>();
const lifetime = 15 * 60_000;
let identity: { account: string; expires: number } | undefined;
let authTimer: ReturnType<typeof setTimeout> | undefined;
let expired: (() => void) | undefined;

export function readKey({ account, workspace, document }: Scope) {
  return 'read:v2:' + [account, workspace, document].filter((part): part is string => !!part).map(encodeURIComponent).join(':');
}

export function onInvalidate(fn: (scope: Scope) => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function marked(key: string) {
  try { return localStorage.getItem(inventory + key); } catch { return null; }
}

function remove(key: string) {
  if (deleting.has(key) || typeof indexedDB === 'undefined') return;
  deleting.add(key);
  try { localStorage.setItem(inventory + key, 'deleting'); } catch { /* memory only */ }
  const retry = () => {
    deleting.delete(key);
    setTimeout(() => remove(key), 1000);
  };
  try {
    const request = indexedDB.deleteDatabase(key);
    // A blocked delete remains queued by IndexedDB until every holder closes.
    // Keep the tombstone across reloads so another open cannot overtake it.
    request.onerror = retry;
    request.onsuccess = () => {
      deleting.delete(key);
      try { localStorage.removeItem(inventory + key); } catch { /* unavailable */ }
    };
  } catch { retry(); }
}

function keys() {
  try { return Object.keys(localStorage).filter(k => k.startsWith(inventory)).map(k => k.slice(inventory.length)); }
  catch { return []; }
}

export function invalidate(scope: Scope, broadcast = true) {
  const prefix = readKey(scope);
  for (const key of Array.from(new Set(keys().concat(Array.from(grants.keys()))))) {
    if (key !== prefix && !key.startsWith(prefix + ':')) continue;
    clearTimeout(grants.get(key)?.timer);
    grants.delete(key);
    remove(key);
  }
  for (const listener of Array.from(listeners)) listener(scope);
  if (broadcast) {
    try {
      localStorage.setItem(signal, JSON.stringify(scope));
      localStorage.removeItem(signal);
    } catch { /* storage disabled */ }
  }
}

function expire() {
  if (!identity || Date.now() < identity.expires) return;
  const account = identity.account;
  identity = undefined;
  invalidate({ account }, false);
  expired?.();
}

export function sessionFromToken(token: string | null) {
  if (!token) return;
  try {
    const { sub, exp } = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (typeof sub === 'string' && sub && Number.isFinite(exp)) return { account: sub, expires: exp * 1000 };
  } catch { /* no locally usable expiry */ }
}

export function setReadSession(token: string | null, onExpired: () => void) {
  const next = sessionFromToken(token);
  const old = identity;
  identity = next;
  expired = onExpired;
  clearTimeout(authTimer);
  if (old && old.account !== next?.account) {
    invalidate({ account: old.account });
    try {
      if (!next && localStorage.getItem(accountKey) === old.account) localStorage.removeItem(accountKey);
    } catch { /* storage unavailable */ }
  }
  if (next) {
    try {
      // A login in a newly opened tab may have no in-memory predecessor.
      const previous = localStorage.getItem(accountKey);
      if (previous && previous !== next.account && previous !== old?.account) invalidate({ account: previous });
      localStorage.setItem(accountKey, next.account);
    } catch { /* storage unavailable */ }
    authTimer = setTimeout(expire, Math.max(0, next.expires - Date.now()));
    for (const key of keys()) {
      if (key.startsWith('read:v1:') || (key.startsWith('read:v2:') && !key.startsWith(readKey(next) + ':'))) remove(key);
    }
  }
}

export function reconcileMemberships(account: string, workspaces: string[]) {
  if (activeAccount() !== account) return;
  const missing = new Set<string>();
  const prefix = readKey({ account }) + ':';
  for (const key of keys().concat(Array.from(grants.keys()))) {
    if (!key.startsWith(prefix)) continue;
    const workspace = key.slice(prefix.length).split(':')[0];
    if (workspace && !workspaces.includes(workspace)) missing.add(workspace);
  }
  missing.forEach(workspace => invalidate({ account, workspace }));
}

export function activeAccount() {
  expire();
  return identity?.account;
}

function valid(scope: ReadScope) {
  const grant = grants.get(readKey(scope));
  return grant && activeAccount() === scope.account && grant.expires > Date.now() ? grant : undefined;
}

// Only a successful online authorization can mint a grant. The inventory and
// IndexedDB intentionally contain no credential capable of reopening a view.
export function authorizeRead(scope: ReadScope, authorizedAt = Date.now()) {
  if (activeAccount() !== scope.account || !identity) return;
  const key = readKey(scope);
  const previous = grants.get(key);
  const expires = Math.min(identity.expires, authorizedAt + lifetime);
  if (expires <= Date.now() || (previous && previous.expires > expires)) return;
  clearTimeout(previous?.timer);
  const timer = setTimeout(() => invalidate(scope, false), expires - Date.now());
  grants.set(key, { ...previous, scope, expires, timer });
  if (typeof indexedDB !== 'undefined') remove('doc:' + scope.document);
}

export function rememberDocument(scope: ReadScope, metadata: DocumentResponse, at: number) {
  if (metadata.document.id !== scope.document || metadata.document.workspace_id !== scope.workspace ||
      !metadata.capabilities.canRead) return;
  authorizeRead(scope, at);
  const grant = valid(scope);
  if (grant) grant.metadata = metadata;
}

export function cachedDocument(scope: ReadScope) {
  const grant = valid(scope);
  return grant?.metadata;
}

export function canReadOffline(scope: ReadScope) { return !!valid(scope); }

async function store(scope: ReadScope, grant: Grant, bytes?: Uint8Array) {
  const key = readKey(scope);
  if (typeof indexedDB === 'undefined' || deleting.has(key) || marked(key) === 'deleting') return;
  // Never attach IndexedDB to the live document. Its updates log can only
  // contain an empty document. The custom entry replaces the previous snapshot.
  const detached = new Y.Doc();
  let persistence: IndexeddbPersistence | undefined;
  try {
    localStorage.setItem(inventory + key, 'present');
    persistence = new IndexeddbPersistence(key, detached);
    await persistence.whenSynced;
    if (grant !== valid(scope) || marked(key) !== 'present') return;
    if (bytes) {
      if (bytes !== grant.bytes) return;
      await persistence.set('confirmed', bytes.slice().buffer);
    } else {
      const saved = await persistence.get('confirmed');
      if (grant === valid(scope) && saved instanceof ArrayBuffer) return new Uint8Array(saved);
    }
  } catch { /* memory-only read continuity when storage is unavailable */ }
  finally { detached.destroy(); await persistence?.destroy().catch(() => undefined); }
}

export function cacheConfirmed(scope: ReadScope, bytes: Uint8Array) {
  const grant = valid(scope);
  if (!grant) return;
  grant.bytes = bytes.slice();
  void store(scope, grant, grant.bytes);
}

export async function readConfirmed(scope: ReadScope) {
  const grant = valid(scope);
  if (!grant) return;
  const bytes = grant.bytes ?? await store(scope, grant);
  if (!bytes || grant !== valid(scope)) return;
  const view = new Y.Doc();
  try {
    Y.applyUpdate(view, bytes);
    return view;
  } catch {
    view.destroy();
    grant.bytes = undefined;
    remove(readKey(scope));
  }
}

if (typeof window !== 'undefined') {
  for (const key of keys()) if (marked(key) === 'deleting') remove(key);
  if (typeof indexedDB !== 'undefined' && indexedDB.databases) {
    void indexedDB.databases().then(dbs => {
      for (const { name } of dbs) if (name?.startsWith('doc:') || name?.startsWith('read:v1:')) remove(name);
    }).catch(() => undefined);
  }
  window.addEventListener('storage', event => {
    if (event.key !== signal || !event.newValue) return;
    try {
      const scope: Scope = JSON.parse(event.newValue);
      if (!scope.account || scope.account !== identity?.account) return;
      if (!scope.workspace) {
        identity = undefined;
        clearTimeout(authTimer);
        expired?.();
      }
      invalidate(scope, false);
    } catch { /* ignore malformed events */ }
  });
  const recheck = () => {
    expire();
    try {
      const current = localStorage.getItem(accountKey);
      if (identity && current && current !== identity.account) {
        const account = identity.account;
        identity = undefined;
        clearTimeout(authTimer);
        invalidate({ account }, false);
        expired?.();
      }
    } catch { /* storage unavailable */ }
    for (const grant of Array.from(grants.values())) if (!valid(grant.scope)) invalidate(grant.scope, false);
  };
  window.addEventListener('pageshow', recheck);
  document.addEventListener('visibilitychange', recheck);
}
