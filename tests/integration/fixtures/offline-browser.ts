// Run through vite-node with vitest.config.ts and the isolated test environment.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { registerUser, loginUser } from '@knowledge/auth';
import { withSystemContext } from '@knowledge/database';
import { createWorkspace } from '../../../apps/api-server/src/lib/workspace-service';
import { createApiApp } from '../../../apps/api-server/src/app';
import { createCollabServer } from '../../../apps/collab-server/src/server';

async function run() {
  const db = new URL(process.env.DATABASE_URL!);
  if (db.host !== 'localhost:5433' || db.pathname !== '/knowledge_test' ||
      process.env.REDIS_URL !== 'redis://localhost:6379/1' || process.env.NODE_ENV !== 'test') throw Error('Test stack required');
  const executable = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/google-chrome','/usr/bin/chromium']
    .find(path => path && existsSync(path));
  if (!executable) throw Error('Set CHROME_PATH to an installed Chromium browser');
  const credentials = { email: randomUUID() + '@example.com', password: randomUUID() };
  const { id } = await registerUser({ ...credentials, displayName: 'Browser fixture' });
  const ownerCredentials = { email:randomUUID()+'@example.com', password:randomUUID() };
  const owner = await registerUser({ ...ownerCredentials, displayName: 'Owner fixture' });
  const ownerToken = (await loginUser(ownerCredentials)).accessToken;
  const workspace = await withSystemContext(db => createWorkspace(db,owner.id,'Offline test'));
  await withSystemContext(db => db.insertInto('workspace_members').values({
    workspace_id:workspace.id, user_id:id, role:'editor',
  }).execute());
  const documentId = randomUUID();
  await withSystemContext(db => db.insertInto('documents').values({
    id: documentId, workspace_id: workspace.id, title: 'Test title', content_text: 'Authorized copy', created_by: id,
  }).execute());
  const { accessToken } = await loginUser(credentials);
  const app = createApiApp();
  const collab = createCollabServer();
  collab.server.listen(0, '127.0.0.1');
  await once(collab.server, 'listening');
  collab.internalServer.listen(0, '127.0.0.1');
  await once(collab.internalServer,'listening');
  process.env.COLLAB_INTERNAL_URL = 'http://127.0.0.1:' + (collab.internalServer.address() as {port:number}).port;
  const port = (collab.server.address() as {port:number}).port;
  const require = createRequire(join(process.cwd(),'package.json'));
  const vite = require.resolve('vite',{ paths: [dirname(require.resolve('vitest'))] });
  const builder = require(require.resolve('esbuild',{ paths: [dirname(vite)] }));
  const bundle = await builder.build({
    entryPoints: ['tests/integration/fixtures/offline-client.tsx'],
    tsconfig: 'apps/web/tsconfig.json', nodePaths: [join(process.cwd(),'apps/web/node_modules')],
    write: false, bundle: true, outfile: 'client.js', jsx: 'automatic',
    define: { 'process.env.NEXT_PUBLIC_COLLAB_URL': JSON.stringify('http://127.0.0.1:' + port),
      'process.env.NEXT_PUBLIC_API_URL': '""', 'process.env.NODE_ENV': '"production"' },
  });
  const route = '/' + randomUUID();
  let finish!: (result: string) => void;
  const result = new Promise<string>(resolve => { finish = resolve; });
  const server = http.createServer((req,res) => {
    if (req.url === route) {
      res.setHeader('Content-Type','text/html');
      res.end('<div id="app"></div><script>window.fixture=' +
        JSON.stringify({ accessToken, id, workspace:workspace.id, document:documentId }) +
        '</script><script src="' + route + '.js"></script>');
    } else if (req.url === route + '.js') {
      res.setHeader('Content-Type','text/javascript');
      res.end(bundle.outputFiles.find((f: any) => f.path.endsWith('.js')).contents);
    } else if (req.url === route + '/downgrade' && req.method === 'POST') {
      void request(app).patch('/api/v1/workspaces/' + workspace.id + '/members/' + id)
        .set('Authorization','Bearer ' + ownerToken).send({ role: 'viewer' })
        .then(response => { res.statusCode = response.status; res.end(); });
    } else if (req.url === route + '/advance' && req.method === 'POST') {
      // The untouched test room has no committed history. Wait for clean eviction
      // before simulating a newer server-side plaintext fixture.
      void (async () => {
        const { getRoom } = await import('../../../apps/collab-server/src/room-manager');
        for (let n = 0; getRoom(documentId) && n < 100; n++) await new Promise(r => setTimeout(r, 30));
        if (getRoom(documentId)) throw Error('Room still active');
        await withSystemContext(db => db.updateTable('documents').set({content_text:'New server copy'})
          .where('id','=',documentId).where('snapshot_key','is',null).returning('id').executeTakeFirstOrThrow());
        res.end('ok');
      })().catch(() => { res.statusCode = 500; res.end(); });
    } else if (req.url === route + '/result') {
      let text = '';
      req.on('data', chunk => text += chunk);
      req.on('end', () => { res.end('ok'); finish(text); });
    } else app(req,res);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  process.env.WEB_APP_URL = 'http://127.0.0.1:' + (server.address() as { port:number }).port;
  const profile = mkdtempSync(join(tmpdir(),'knowledge-offline-'));
  const chrome = spawn(executable, ['--headless=new','--no-first-run','--disable-sync',
    '--disable-background-networking','--disable-popup-blocking','--disable-background-timer-throttling',
    '--user-data-dir=' + profile, 'http://127.0.0.1:' + (server.address() as { port:number }).port + route],
    { windowsHide:true, stdio:'ignore' });
  const timer = setTimeout(() => finish('Browser timeout'), 45000);
  try {
    const message = await result;
    if (!message.startsWith('PASS ')) throw new Error(message);
    console.log(message);
  } finally {
    clearTimeout(timer);
    chrome.kill();
    server.close();
    server.closeAllConnections();
    await collab.drain();
    if (chrome.exitCode === null && chrome.signalCode === null) await once(chrome,'exit');
    // Remove only the fresh disposable profile created above.
    if (dirname(profile) === tmpdir()) rmSync(profile, { recursive:true, force:true, maxRetries:5 });
  }
}
run().then(() => process.exit(0), err => { console.error(err); process.exit(1); });
