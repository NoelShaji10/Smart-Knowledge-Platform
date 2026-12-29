// Local disposable image rehearsal. No host ports, mounted source or external mail.
const { execFileSync, spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const secret = () => randomBytes(32).toString('hex');
const network = 'skp-smoke-' + randomUUID();
const live = new Map();
const logs = new Map();
const captured = new Map();
const canary = 'SKP_CANARY_' + secret();
const name = app => network + '-' + app;
const image = app => 'skp-local/' + app + ':a11';
const docker = (args, input, env = {}) => execFileSync('docker', args, {
  input, env: { ...process.env, ...env }, timeout: 90000, encoding: 'utf8',
  stdio: ['pipe', 'pipe', 'pipe'],
}).trim();
function run(app, tag, env, options = [], command = []) {
  const id = docker(['run', '--rm', '-d', '--name', name(app), '--network', network,
    '--network-alias', app, ...Object.keys(env).flatMap(k => ['-e', k]), ...options, tag, ...command], undefined, env);
  live.set(app, id);
  const watcher = spawn('docker', ['logs','--follow',id], { windowsHide: true });
  captured.set(app, new Promise(resolve => watcher.once('close', resolve)));
  for (const stream of [watcher.stdout,watcher.stderr]) stream.on('data', chunk => {
    logs.set(app, (logs.get(app) || '') + chunk);
  });
}
function stop(app) {
  const id = live.get(app);
  if (id) {
    docker(['stop', '-t', '45', id]);
    live.delete(app);
  }
}
const inside = (app, code) => docker(['exec', '-i', live.get(app), 'node', '-'], code);
async function wait(label, check) {
  for (let attempt = 0; attempt < 40; attempt++) {
    try { if (check()) return; } catch { /* retry startup */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('Timeout waiting for ' + label);
}
async function smoke(rehearse) {
  for (const app of ['web','api-server','collab-server','workers']) {
    const config = JSON.parse(docker(['image','inspect',image(app),'--format','{{json .Config}}']));
    assert.equal(config.User, 'node');
    assert.equal(config.Env.some(item => /SECRET|PASSWORD|DATABASE_URL|ACCESS_KEY|SMTP_|TOKEN/.test(item)), false);
    docker(['run','--rm','--network','none',image(app),'node','-'],
      "const fs = require('fs'); if (fs.readdirSync('.').some(f => f.startsWith('.env'))) process.exit(1)");
  }
  docker(['network', 'create', '--internal', network]);
  try {
    const admin = secret(), password = secret(), storage = secret();
    run('db', 'postgres@sha256:e17e86066e5ef83e0952a9347f5c792b7ece00972e2aa787a6986f471b3dd3d5',
      { POSTGRES_USER: 'app', POSTGRES_DB: 'knowledge_test', POSTGRES_PASSWORD: admin },
      ['--tmpfs', '/var/lib/postgresql/data']);
    run('redis','redis@sha256:ff02b58f971e7d7d156a1267e283fcbbeee91773b6aa36c49dac28ecfe28eadf',{},['--tmpfs','/data']);
    run('storage','minio/minio@sha256:14cea493d9a34af32f524e538b8346cf79f3321eff8e708c1e2960462bd8936e',
      { MINIO_ROOT_USER: 'fixture', MINIO_ROOT_PASSWORD: storage }, ['--tmpfs','/data'], ['server','/data']);
    await wait('fresh PostgreSQL', () => docker(['exec',live.get('db'),'pg_isready','-h','127.0.0.1','-U','app','-d','knowledge_test']));
    docker(['run','--rm','--network',network,'-e','NODE_ENV=test','-e','MIGRATION_DATABASE_URL',
      image('api-server'),'node','node_modules/@knowledge/database/dist/migrate.js'], undefined,
      { MIGRATION_DATABASE_URL: 'postgres://app:' + admin + '@db/knowledge_test' });
    docker(['run','--rm','-i','--network',network,'-e','NODE_ENV=test','-e','MIGRATION_DATABASE_URL',
      image('api-server'),'node','-'], fs.readFileSync(__dirname + '/bootstrap-jobs.cjs'),
      { MIGRATION_DATABASE_URL: 'postgres://app:' + admin + '@db/knowledge_test' });
    const sql = query => docker(['exec','-i',live.get('db'),'psql','-v','ON_ERROR_STOP=1','-U','app','-d','knowledge_test','-At'],query);
    assert.equal(sql('select count(*) from schema_migrations;'), '23');
    assert.equal(sql("select has_database_privilege('knowledge_app',current_database(),'CREATE');"), 'f');
    sql("ALTER ROLE knowledge_app PASSWORD '" + password + "';");
    console.log('All 23 migrations applied on isolated PostgreSQL');
    const common = { DATABASE_URL: 'postgres://knowledge_app:' + password + '@db/knowledge_test', WEB_APP_URL: 'https://alpha.invalid' };
    const core = { ...common, INTERNAL_SERVICE_KEY: secret(), REDIS_URL: 'redis://redis/1',
      MINIO_ENDPOINT: 'http://storage:9000', MINIO_ACCESS_KEY: 'fixture', MINIO_SECRET_KEY: storage };
    const mail = { ...common, SMTP_HOST: 'blocked.invalid', SMTP_USER: 'synthetic', SMTP_PASS: secret(), EMAIL_ENCRYPTION_KEY: secret() };
    if (rehearse) return await rehearse({ docker, live, run, network, image, core, sql, storage, secret });
    run('collab-server', image('collab-server'), core);
    const probe = url => inside('collab-server', "fetch('" + url + "',{signal:AbortSignal.timeout(3000)}).then(r=>console.log(r.status))") === '200';
    await wait('collaboration', () => probe('http://127.0.0.1:3001/health'));
    run('api-server', image('api-server'), { ...core, ...mail, JWT_SECRET: secret() });
    await wait('API', () => probe('http://api-server:3002/health'));
    run('workers', image('workers'), mail);
    run('web', image('web'), {});
    await wait('web', () => probe('http://web:3000/api/health'));
    await wait('worker schedule', () => sql("select count(*) from pgboss.schedule where name='invitation.reconcile';") === '1');
    console.log('Four non-root images ready, no optional services');
    const check = inside('api-server', `
      require('./dist/runtime');
      const assert = require('node:assert/strict');
      const { registerUser,loginUser } = require('@knowledge/auth');
      (async () => {
        const email = crypto.randomUUID()+'@example.com', password = crypto.randomUUID();
        await registerUser({email,password,displayName:'Fixture'});
        const {accessToken} = await loginUser({email,password});
        const post = async (path, data) => {
          const res = await fetch('http://web:3000/api/v1/'+path,{method:'POST',
            headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json',Origin:'https://alpha.invalid'},
            body:JSON.stringify(data)});
          assert.ok(res.ok,path+' '+res.status);
          return res.json();
        };
        const {workspace} = await post('workspaces',{name:'Image test'});
        const {document} = await post('workspaces/'+workspace.id+'/documents',{title:'${canary}'});
        const {ticket} = await post('ws/ticket',{workspaceId:workspace.id,documentId:document.id});
        const denied = await fetch('http://web:3000/api/v1/invitations/${canary}?ticket=${canary}');
        assert.ok(!denied.ok);
        const ws = new WebSocket('ws://collab-server:3001/ws/doc/'+document.id+'?ticket='+ticket);
        await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;setTimeout(reject,6000)});
        ws.close();
        await assert.rejects(fetch('http://collab-server:3003/health',{signal:AbortSignal.timeout(2000)}));
        console.log('API rewrite, authenticated WS and private listener exclusion passed');
        process.exit(0);
      })().catch(e=>{console.error(e?.message);process.exit(1)});
    `);
    assert.match(check,/exclusion passed/);
    console.log('API rewrite, authenticated WS and private listener exclusion passed');
    stop('web');
    stop('api-server');
    stop('workers');
    stop('collab-server');
    await wait('collaboration drain', () => logs.get('collab-server')?.includes('Drain complete'));
    for (const app of ['api-server','collab-server','workers','web']) {
      await captured.get(app);
      const output = logs.get(app) || '';
      assert.ok(![canary, admin, password, storage, core.INTERNAL_SERVICE_KEY, mail.SMTP_PASS,
        mail.EMAIL_ENCRYPTION_KEY, '?ticket=', 'Bearer '].some(v => output.includes(v)), 'Unsafe log from '+app);
      if (app !== 'web') assert.ok(output.includes('Service signals') && output.includes('rssBytes'), 'No signals from '+app);
    }
    console.log('Image signals present and service logs free of fixture credentials, ticket URLs and content canaries');
    console.log('Application containers stopped and collaboration drain confirmed');
  } catch (error) {
    for (const [app,log] of logs) {
      if (log.includes(canary) || log.includes('?ticket=')) continue;
      const issues = log.match(/(?:error|fatal|denied|failed|missing|not found|exception|ECONN|ENOTFOUND|permission|does not exist)[^\n]{0,100}/ig);
      if (issues) console.warn(app, issues.slice(-4).map(s => s.replace(/\S*:\/\/\S+|[a-f\d]{24,}/gi,'[redacted]')));
    }
    throw error;
  } finally {
    for (const app of [...live.keys()].reverse()) {
      try { stop(app); } catch { console.warn('Check disposable fixture', name(app)); }
    }
    docker(['network','rm',network]);
  }
}
module.exports = { smoke };
if (require.main === module) smoke().catch(error => {
  console.error('Image smoke failed', error.status ?? error.message,
    error.stderr?.split('\n')[0]?.replace(/postgres:\/\/[^ ]+/g,'[redacted]'));
  process.exitCode = 1;
});
