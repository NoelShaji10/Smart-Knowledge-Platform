// Synthetic only. One writer at a time, never reads host connection settings.
// Both the logical dump and object payloads live only for this isolated rehearsal.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { smoke } = require('./smoke-images.cjs');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function inventory(objects, references) {
  const required = new Set(references);
  const rows = objects.map(({Bucket, Key, Metadata, Body}) => {
    const bytes = Buffer.from(Body,'base64'), digest = sha(bytes);
    const path = Bucket+'/'+Key;
    const expected = Key.match(/\/([a-f0-9]{64})(?:\/|\.yjs$)/)?.[1];
    if (expected && digest !== expected) throw Error('corrupt object');
    const reason = required.delete(path) ? 'referenced' :
      Key.includes('/candidates/') ? 'candidate' : 'unknown';
    return {path, Metadata, digest, length:bytes.length, reason, protected:true};
  });
  if (required.size) throw Error('missing object');
  return rows.sort((a,b)=>a.path.localeCompare(b.path));
}
function validate(manifest, objects, ledger) {
  assert.deepEqual(ledger,manifest.sql.map(row=>row.id),'ledger mismatch');
  assert.deepEqual(inventory(objects,manifest.references),manifest.inventory,'object mismatch');
}
async function rehearse({docker,live,run,network,image,core,sql,storage,secret}) {
  const start = performance.now();
  const fixtureCode = fs.readFileSync(__dirname+'/recovery-fixture.cjs','utf8');
  const db = args => docker(['exec',live.get('db'),...args]);
  const target = query => db(['psql','-v','ON_ERROR_STOP=1','-U','app','-d','drill_restore','-Atc',query]);
  const env = {...core,NODE_ENV:'test',EMAIL_PROVIDER:'mock',JWT_SECRET:secret()};
  const clean = {...env,DATABASE_URL:env.DATABASE_URL.replace('/knowledge_test','/drill_restore'),
    MINIO_ENDPOINT:'http://destination:9000', REDIS_URL:'redis://fresh/1'};
  let fixture;
  function step(mode,options=env,objects) {
    const output = docker(['run','--rm','-i','--network',network,...Object.keys(options).flatMap(k=>['-e',k]),
      image(mode==='seed'?'api-server':'collab-server'),'node','-'],
      'const payload='+JSON.stringify({mode,fixture,objects})+';\n'+fixtureCode,options);
    return JSON.parse(output.split('\n').find(line=>line.startsWith('RESULT=')).slice(7));
  }
  fixture = step('seed');
  step('write');
  // The one-shot source process has exited. No server, scheduler or consumer runs here.
  assert.equal(sql("select count(*) from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and backend_type='client backend'"),'0');
  const ledger = query => query('select id from schema_migrations order by id').split('\n');
  const tableState = query => Object.fromEntries(['documents','document_versions','document_permissions',
    'workspace_members','workspace_invitations','audit_events','schema_migrations','pgboss.job'].map(table =>
      [table,sha(query('select to_jsonb(t)::text from '+table+' t order by 1'))]));
  // This fixture deliberately declares one implicit legacy object and one SQL-only document.
  assert.match(fixture.legacy,/^[0-9a-f-]{36}$/);
  const references = query => query(`
    select case when snapshot_key like 'snapshots/%' or snapshot_key like 'versions/%' then snapshot_key
      when snapshot_key like '%/latest.yjs' then 'snapshots/'||snapshot_key
      when snapshot_key is not null then 'versions/'||snapshot_key
      when recovery_generation is null and coalesce(snapshot_version,0)=0 and id='${fixture.legacy}'
        then 'snapshots/'||id||'/latest.yjs' end from documents
    union select case when snapshot_key like 'versions/%' then snapshot_key else 'versions/'||snapshot_key end
      from document_versions where snapshot_key is not null order by 1`).split('\n').filter(Boolean);
  const state = tableState(sql);
  assert.equal(sql("select count(*) from workspace_invitations where claim_id is not null"),'1');
  assert.equal(sql("select count(*) from document_permissions where role='viewer'"),'1');
  fixture.current = sql('select snapshot_key from documents where recovery_generation is not null');
  const generation = query => Number(query('select max(recovery_generation) from documents'));
  const archive = '/var/lib/postgresql/data/drill.dump';
  db(['pg_dump','-U','app','-Fc','-d','knowledge_test','-f',archive]);
  const dumpHash = () => db(['sha256sum',archive]).split(' ')[0];
  const objects = step('export');
  const dir = __dirname+'/../packages/database/migrations/';
  const refs = references(sql);
  const manifest = {
    cut:sql('select now(),pg_current_wal_lsn()'), generation:generation(sql), dump:dumpHash(),
    builds:['api-server','collab-server'].map(app=>docker(['image','inspect',image(app),'--format','{{.Id}}'])),
    sql:fs.readdirSync(dir).filter(id=>id.endsWith('.sql')).sort().map(id=>({id,hash:sha(fs.readFileSync(dir+id))})),
    state, references:refs, inventory:inventory(objects,refs),
  };
  validate(manifest,objects,ledger(sql));
  assert.ok(manifest.inventory.some(item=>item.reason==='candidate'));
  assert.equal(refs.length,5);
  const withoutLegacy = objects.filter(item=>item.Key!==fixture.legacy+'/latest.yjs');
  assert.throws(()=>validate(manifest,withoutLegacy,ledger(sql)),/missing object/);
  const bad = objects.map(item=>item.Key===fixture.current?{...item,Body:'AAAA'}:item);
  assert.throws(()=>validate(manifest,bad,ledger(sql)),/corrupt object/);
  assert.throws(()=>validate(manifest,objects,ledger(sql).slice(1)),/ledger mismatch/);
  console.log('Manifest',sha(JSON.stringify(manifest)),manifest.cut,'generation',manifest.generation,
    'objects',objects.length,'references',refs.length,'missing, corrupt and ledger controls passed');
  run('fresh','redis@sha256:ff02b58f971e7d7d156a1267e283fcbbeee91773b6aa36c49dac28ecfe28eadf',{},['--tmpfs','/data']);
  run('destination','minio/minio@sha256:14cea493d9a34af32f524e538b8346cf79f3321eff8e708c1e2960462bd8936e',
    {MINIO_ROOT_USER:'fixture',MINIO_ROOT_PASSWORD:storage},['--tmpfs','/data'],['server','/data']);
  db(['createdb','-U','app','-T','template0','drill_restore']);
  function importSql() {
    assert.equal(target("select count(*) from pg_class where relnamespace='public'::regnamespace"),'0','nonempty database');
    assert.equal(dumpHash(),manifest.dump);
    db(['pg_restore','--single-transaction','-U','app','-d','drill_restore',archive]);
  }
  importSql();
  assert.throws(importSql,/nonempty database/);
  assert.deepEqual(tableState(target),state);
  assert.deepEqual(references(target),refs);
  assert.equal(docker(['exec',live.get('fresh'),'redis-cli','-n','1','dbsize']),'0');
  step('import',clean,objects);
  assert.throws(()=>step('import',clean,objects),err=>err.stderr?.includes('nonempty destination'));
  validate(manifest,step('export',clean),ledger(target));
  console.log('Nonempty SQL and bucket controls, empty Redis, grants, ACL, audit, claims and decoded bytes matched');
  step('resume',clean);
  step('restart',clean);
  assert.equal(target('select string_agg(version_number::text,\',\' order by version_number) from document_versions'),'1,2,3,4,5');
  assert.equal(target('select max(restore_epoch) from documents'),'2');
  assert.ok(generation(target)>manifest.generation);
  assert.deepEqual(tableState(sql),state);
  validate(manifest,step('export'),ledger(sql));
  console.log('Source unchanged, replay, save, restore and restart passed. Final generation',generation(target),
    'rehearsal ms',Math.round(performance.now()-start));
}
module.exports = {inventory,validate};
if (require.main === module) smoke(rehearse).catch(error=>{
  console.error('Drill failed',error.status ?? error.message,error.stderr?.slice(0,280).replace(/\S*:\/\/\S+/g,'[redacted]'));
  process.exitCode=1;
});
