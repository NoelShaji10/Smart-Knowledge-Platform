import React from 'react';
import { createRoot } from 'react-dom/client';
import { DocumentEditor } from '@/components/editor/DocumentEditor';
import { VersionHistoryPanel } from '@/components/documents/VersionHistoryPanel';
import { ToastProvider } from '@/components/ui/Toast';
import { AuthContext } from '@/contexts/AuthContext';
import { api, ApiError, setAccessToken, getAccessToken } from '@/lib/api';
import { activeAccount, authorizeRead, cacheConfirmed, canReadOffline, invalidate, readConfirmed,
  readKey, onInvalidate } from '@/lib/read-cache';
import * as Y from 'yjs';

const { id, accessToken, workspace, document:docId } = (window as any).fixture;
const scope = { account:id, workspace, document:docId };
const key = readKey(scope);
const report = (body:string) => fetch(location.pathname + '/result',{method:'POST',body});
window.onerror = (_message,_file,_line,_column,error) => { void report(String(error)); };
const names = async () => (await indexedDB.databases()).map(d => d.name);
const assert = (value:unknown, reason:string) => { if (!value) throw Error(reason); };
async function until(check:() => unknown, reason:string) {
  for (let i=0;i<160;i++) {
    if (await check()) return;
    await new Promise(r => setTimeout(r,40));
  }
  throw Error(reason);
}
async function smoke() {
  if (location.hash === '#second') {
    assert(!activeAccount() && !await readConfirmed(scope), 'cold launch read');
    setAccessToken(accessToken);
    assert(!canReadOffline(scope), 'grant persisted through launch');
    authorizeRead(scope);
    onInvalidate(() => {
      if (!getAccessToken()) window.opener.postMessage('cleared', location.origin);
    });
    window.opener.postMessage('ready', location.origin);
    return;
  }
  setAccessToken(accessToken);
  const legacy = 'doc:' + docId;
  await new Promise<void>(resolve => {
    const req = indexedDB.open(legacy);
    req.onsuccess = () => { req.result.close(); resolve(); };
  });
  const res = await api.getDocument(workspace,docId);
  const root = createRoot(document.getElementById('app')!);
  const user = { id, email:'browser@example.com', displayName:'Reader' };
  const ticket = api.requestWsTicket;
  let offline = false;
  api.requestWsTicket = (...args) => offline ? Promise.reject(new ApiError('offline',0)) : ticket(...args);
  const render = () => root.render(<AuthContext.Provider value={{ user } as any}><ToastProvider>
    <DocumentEditor workspaceId={workspace} document={res.document} collaborative />
  </ToastProvider></AuthContext.Provider>);
  render();
  const title = () => document.querySelector<HTMLInputElement>('input[aria-label="Document Title"]');
  const editor = () => document.querySelector<HTMLElement>('.ProseMirror');
  await until(() => editor()?.isContentEditable && editor()?.textContent?.includes('Authorized copy') &&
    title()?.disabled === false, 'live editor did not hydrate');
  await until(async () => (await names()).includes(key) && !(await names()).includes(legacy),'legacy or scoped cache');
  const second = window.open(location.pathname + '#second','_blank');
  assert(second,'second tab');
  let signal = '';
  window.onmessage = e => { if (e.source === second) signal = e.data; };
  await until(() => signal === 'ready','cold tab missing');
  offline = true;
  window.dispatchEvent(new Event('offline'));
  await until(() => title()?.disabled && !editor()?.isContentEditable &&
    editor()?.textContent?.includes('Authorized copy'), 'offline read-only');
  const detached = await readConfirmed(scope);
  assert(detached, 'no confirmed copy');
  detached!.getText('private').insert(0,'offline change');
  detached!.destroy();
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true}));
  await api.updateDocument(workspace,docId,{title:'forbidden'}).then(() => { throw Error('offline PATCH'); },
    error => assert(error.status === 403,'wrong PATCH rejection'));
  assert((await fetch(location.pathname + '/advance',{method:'POST'})).ok, 'server fixture advance');
  offline = false;
  window.dispatchEvent(new Event('online'));
  await until(() => editor()?.isContentEditable && title()?.disabled === false,'reconnect');
  await until(() => editor()?.textContent?.includes('New server copy') &&
    !editor()?.textContent?.includes('Authorized copy'), 'old bytes survived reconnect');
  assert(!(await readConfirmed(scope))!.getText('private').length, 'offline upload');
  await api.createVersion(workspace, docId);
  await api.updateDocument(workspace, docId, { contentText: 'Later draft' });
  await until(() => editor()?.textContent?.includes('Later draft'), 'live draft');
  await api.createVersion(workspace, docId);
  const panel = document.body.appendChild(document.createElement('div'));
  const history = createRoot(panel);
  let restored = false;
  history.render(<ToastProvider><VersionHistoryPanel workspaceId={workspace} documentId={docId}
    onClose={() => {}} onVersionRestored={() => { restored = true; }} /></ToastProvider>);
  const buttons = (label: string) => Array.from(panel.querySelectorAll('button'))
    .filter(button => button.textContent?.trim() === label);
  await until(() => buttons('Preview').length === 2, 'two checkpoints');
  buttons('Preview')[1].click();
  await until(() => buttons('Restore This Version').length, 'preview restore');
  buttons('Restore This Version')[0].click();
  await until(() => buttons('Confirm Restore').length, 'explicit confirmation');
  assert(!restored && panel.textContent?.includes('Unconfirmed edits'), 'missing restore warning');
  const originalFetch = window.fetch;
  const retryIds: string[] = [];
  window.fetch = async (input, init) => {
    const response = await originalFetch(input, init);
    if (String(input).endsWith('/restore') && init?.method === 'POST') {
      retryIds.push(new Headers(init.headers).get('Idempotency-Key') || '');
      if (retryIds.length === 1 && response.ok) throw new TypeError('Lost restore receipt');
    }
    return response;
  };
  buttons('Confirm Restore')[0].click();
  await until(() => panel.textContent?.includes('Restore outcome unknown'), 'ambiguous restore guidance');
  buttons('Confirm Restore')[0].click();
  await until(() => restored && editor()?.isContentEditable && editor()?.textContent?.includes('New server copy')
    && !editor()?.textContent?.includes('Later draft'), 'restored document after fresh sync');
  assert((await api.listVersions(workspace, docId)).versions.length === 3, 'duplicate restore');
  window.fetch = originalFetch;
  assert(retryIds.length === 2 && retryIds[0] && retryIds[0] === retryIds[1], 'restore identity changed');
  history.unmount();
  panel.remove();
  assert((await fetch(location.pathname + '/downgrade',{method:'POST'})).ok,'role change');
  await until(() => title()?.disabled && !editor()?.isContentEditable &&
    document.body.textContent?.includes('View-Only mode'), 'viewer downgrade');
  const holder = await new Promise<IDBDatabase>(resolve => {
    const req = indexedDB.open(key);
    req.onsuccess = () => resolve(req.result);
  });
  await until(() => new Promise<boolean>(resolve => {
    const req = holder.transaction('custom').objectStore('custom').get('confirmed');
    req.onsuccess = () => resolve(req.result instanceof ArrayBuffer && req.result.byteLength > 2);
  }), 'IndexedDB confirmed bytes');
  invalidate(scope);
  await until(() => localStorage.getItem('knowledge:read:' + key) === 'deleting','blocked deletion');
  assert(!await readConfirmed(scope),'blocked cache visible');
  holder.close();
  await until(async () => !(await names()).includes(key),'delete after unblock');
  const other = { ...scope, document:'inactive' };
  authorizeRead(other, Date.now() - 900000 + 250);
  assert(canReadOffline(other),'initial grant');
  await until(() => !canReadOffline(other),'15 minute expiry');
  authorizeRead(other);
  const sample = new Y.Doc();
  cacheConfirmed(other,Y.encodeStateAsUpdate(sample));
  await until(async () => (await names()).includes(readKey(other)),'inactive cache missing');
  setAccessToken('x.' + btoa(JSON.stringify({sub:'second-account',exp:Date.now()/1000+120})) + '.x');
  await until(() => signal === 'cleared','cross-tab logout');
  await until(async () => !(await names()).includes(readKey(other)), 'inactive purge');
  assert(!canReadOffline(other) && !await readConfirmed(other),'account switch');
  second?.close();
  root.unmount();
  await report('PASS real editor + WS, offline read, denied PATCH, fresh server content, preview confirmation, restore and reconnect, viewer downgrade, persisted snapshot, cold launch, legacy retirement, blocked deletion, 15-minute cutoff, account switch, inactive purge and cross-tab logout');
}
smoke().catch(error => report(String(error)));
