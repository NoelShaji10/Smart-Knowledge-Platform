// Executed from stdin inside a one-shot application container on the internal drill network.
const assert = require('node:assert/strict');
const { withSystemContext } = require('@knowledge/database');
const uuid = () => crypto.randomUUID();
async function seed() {
  const { registerUser } = require('@knowledge/auth');
  const { createWorkspace } = require('./dist/lib/workspace-service');
  const account = () => registerUser({ email: uuid()+'@example.com', password: uuid(), displayName: 'Drill' });
  const {id: owner} = await account(), {id: reader} = await account();
  const {id: workspace} = await withSystemContext(db => createWorkspace(db,owner,'Drill'));
  const id = uuid(), legacy = uuid(), plain = uuid();
  await withSystemContext(async db => {
    await db.insertInto('workspace_members').values({workspace_id: workspace,user_id: reader,role:'editor'}).execute();
    await db.insertInto('documents').values([id,legacy,plain].map(key => ({
      id:key, workspace_id:workspace, title:'Drill', content_text:key === plain ? 'Plain' : key === legacy ? 'Legacy' : '', created_by:owner,
    }))).execute();
    await db.insertInto('document_permissions').values({document_id:id,user_id:reader,role:'viewer',granted_by:owner}).execute();
    await db.insertInto('workspace_invitations').values({
      workspace_id:workspace, inviter_id:owner,invitee_email:'fixture@example.com',role:'viewer',status:'pending',
      token_hash:uuid().replaceAll('-','').repeat(2),expires_at:new Date(Date.now()+86400000),
      email_delivery_status:'processing',claim_id:uuid(),claim_expires_at:new Date(Date.now()+600000),
    }).execute();
  });
  return {owner,reader,workspace,id,legacy,plain,operationId:uuid()};
}
async function run({mode, fixture, objects}) {
  assert.equal(process.env.NODE_ENV,'test');
  if (mode === 'seed') return seed();
  const {id,legacy,plain,owner,workspace,operationId} = fixture;
  const Y = require('yjs');
  const storage = require('@knowledge/storage');
  const s3 = storage.getS3Client();
  const {ListObjectsV2Command,GetObjectCommand,PutObjectCommand} =
    require('node:module').createRequire(require.resolve('@knowledge/storage'))('@aws-sdk/client-s3');
  const rooms = require('./dist/room-manager');
  const text = async key => (await rooms.getOrCreateRoom(key)).doc.getText('default');
  const checkpoint = () => rooms.createDocumentCheckpoint(id,workspace,owner);
  const restore = op => rooms.restoreDocument(id,1,owner,{operationId:op});
  const formatted = [{insert:'Alpha', attributes:{bold:true}}];
  if (['write','resume','restart'].includes(mode)) {
    const {assertVersionActor} = require('./dist/version-authority');
    await assertVersionActor(owner,workspace,id);
    await assert.rejects(assertVersionActor(fixture.reader,workspace,id),{status:403});
  }
  if (mode === 'write') {
    await storage.ensureBucketsExist();
    const doc = new Y.Doc();
    doc.getText('default').insert(0,'Legacy',{italic:true});
    const bytes = Y.encodeStateAsUpdate(doc);
    await storage.saveRecoverySnapshot(legacy,bytes,0);
    await storage.saveCandidate(legacy,0,uuid(),bytes);
    const body = await text(id);
    body.insert(0,'Alpha',{bold:true});
    await checkpoint();
    body.insert(5,' Beta');
    await checkpoint();
    assert.equal((await restore(operationId)).newVersion.version_number,3);
    return true;
  }
  if (mode === 'resume' || mode === 'restart') {
    assert.deepEqual((await text(id)).toDelta(),formatted);
    assert.deepEqual((await text(legacy)).toDelta(),[{insert:'Legacy',attributes:{italic:true}}]);
    assert.match((await rooms.getOrCreateRoom(plain)).doc.getXmlFragment('default').toString(),/Plain/);
    assert.equal((await restore(operationId)).newVersion.version_number,3);
    if (mode === 'resume') {
      (await text(id)).insert(0,'New ');
      assert.equal((await checkpoint()).version_number,4);
      assert.equal((await restore(uuid())).newVersion.version_number,5);
    }
    return true;
  }
  if (mode === 'import') await storage.ensureBucketsExist();
  const inventory = [];
  for (const Bucket of ['snapshots','versions']) {
    let token;
    do {
      const page = await s3.send(new ListObjectsV2Command({Bucket,ContinuationToken:token}));
      for (const {Key} of page.Contents || []) {
        const obj = await s3.send(new GetObjectCommand({Bucket,Key}));
        const data = await obj.Body.transformToByteArray();
        const doc = new Y.Doc();
        Y.applyUpdate(doc,data);
        assert.ok(!doc.store.pendingDs && !doc.store.pendingStructs);
        const delta = doc.getText('default').toDelta();
        if (Key.startsWith(id+'/') && (Bucket === 'versions' || Key === fixture.current)) {
          if (Key.endsWith('/2.yjs')) assert.equal(doc.getText('default').toString(),'Alpha Beta');
          else assert.deepEqual(delta,formatted);
        }
        inventory.push({Bucket,Key,Metadata:obj.Metadata,Body:Buffer.from(data).toString('base64')});
      }
      token = page.NextContinuationToken;
    } while (token);
  }
  if (mode === 'import') {
    assert.equal(inventory.length,0,'nonempty destination');
    for (const item of objects) {
      await s3.send(new PutObjectCommand({...item,Body:Buffer.from(item.Body,'base64'),IfNoneMatch:'*'}));
    }
    return true;
  }
  return inventory;
}
run(payload).then(data=>process.stdout.write('RESULT='+JSON.stringify(data)+'\n',()=>process.exit(0)))
  .catch(err=>{console.error(err.name,err.code || '',err.message.split('\n')[0]);process.exit(1)});
