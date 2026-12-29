import { getDocumentTree } from '../../apps/api-server/src/lib/document-service';
import { liveEdit } from './fixtures/live-edit';
import { beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { registerUser, loginUser } from '@knowledge/auth';
import { createScopedDb, documentAccess, getSystemDb, runMigrations, sql, withSystemContext } from '@knowledge/database';
import { createApiApp } from '../../apps/api-server/src/app';
import { createWorkspace } from '../../apps/api-server/src/lib/workspace-service';

const app = createApiApp();
const roles = ['owner', 'admin', 'editor', 'viewer', 'outsider'] as const;
const overrides = [null, 'none', 'viewer', 'editor'] as const;
const access = ['EEEE', 'EDRE', 'EDRE', 'RDRE', 'DDDD'];
const users: { id: string; token: string }[] = [];
const documents = overrides.map(() => randomUUID());
let ws: string;
const path = (id: string) => '/api/v1/workspaces/' + ws + '/documents/' + id;
const auth = (i: number) => ({ Authorization: 'Bearer ' + users[i].token });

beforeAll(async () => {
  await runMigrations();
  for (const role of roles) {
    const email = randomUUID() + '@example.com';
    const credentials = { email, password: 'Password123!' };
    const user = await registerUser(getSystemDb(), { ...credentials, displayName: role });
    users.push({ id: user.id, token: (await loginUser(getSystemDb(), credentials)).accessToken });
  }
  const owner = users[0].id;
  ws = (await createWorkspace(getSystemDb(), owner, 'Document authority')).id;
  await withSystemContext(async db => {
    for (const [i, role] of roles.entries()) {
      if (role !== 'owner' && role !== 'outsider') {
        await db.insertInto('workspace_members').values({ workspace_id: ws, user_id: users[i].id, role }).execute();
      }
    }
    for (const [j, id] of documents.entries()) {
      await db.insertInto('documents').values({ id, workspace_id: ws, created_by: users[2].id,
        title: 'protected-title', content_text: 'protected-body', parent_id: null, snapshot_key: null }).execute();
      await db.insertInto('document_versions').values({ document_id: id, version_number: 1, trigger: 'manual',
        created_by: owner, snapshot_key: null, title: 'protected-title', content_text: 'protected-history' }).execute();
      const role = overrides[j];
      if (role) await db.insertInto('document_permissions').values(users.map(user => ({
        document_id: id, user_id: user.id, role, granted_by: owner,
      }))).execute();
    }
  });
}, 20000);

describe('restore epoch authority', () => {
  for (const [i, role] of roles.entries()) {
    it(role + ' cannot seed a nonzero epoch', async () => {
      const insert = (restore_epoch: number) => createScopedDb(users[i].id).execute(db =>
        db.insertInto('documents').values({
          workspace_id: ws, created_by: users[i].id, title: 'Epoch test',
          parent_id: null, snapshot_key: null, content_text: '', restore_epoch,
        }).executeTakeFirstOrThrow());
      if (i < 3) await insert(0);
      else await expect(insert(0)).rejects.toMatchObject({ code: '42501' });
      await expect(insert(1)).rejects.toMatchObject({ code: '42501' });
    });

    it(role + ' cannot change an existing epoch', async () => {
      const id = randomUUID();
      await withSystemContext(db => db.insertInto('documents').values({
        id, workspace_id: ws, created_by: users[2].id, title: 'Epoch test',
        parent_id: null, snapshot_key: null, content_text: '',
      }).execute());
      const scoped = createScopedDb(users[i].id);
      const update = scoped.execute(db => db.updateTable('documents').set({ restore_epoch: 7 })
        .where('id', '=', id).executeTakeFirst());
      if (i < 3) await expect(update).rejects.toMatchObject({ code: '42501' });
      else expect((await update).numUpdatedRows).toBe(0n);
      const edited = await scoped.execute(db => db.updateTable('documents').set({ title: 'protected-title' })
        .where('id', '=', id).executeTakeFirst());
      expect(edited.numUpdatedRows).toBe(i < 3 ? 1n : 0n);
      const row = await withSystemContext(db => db.selectFrom('documents').select('restore_epoch')
        .where('id', '=', id).executeTakeFirstOrThrow());
      expect(row.restore_epoch).toBe(0);
    });
  }
});

describe('W6a runtime and REST authority', () => {
  for (const [i, role] of roles.entries()) {
    for (const [j, override] of overrides.entries()) {
      it(role + ' / ' + (override ?? 'inherit'), async () => {
        const id = documents[j];
        const read = access[i][j] !== 'D';
        const edit = access[i][j] === 'E';
        const scoped = createScopedDb(users[i].id);
        await scoped.execute(async db => {
          const runtime = await sql<{ actor: string }>`select current_user as actor`.execute(db);
          expect(runtime.rows[0].actor).toBe('knowledge_app');
          const batch = await documentAccess(db, ws, documents);
          const caps = batch.get(id)?.capabilities;
          expect(caps?.canRead ?? false).toBe(read);
          expect(caps?.canEdit ?? false).toBe(edit);
          expect((await documentAccess(db, randomUUID(), [id])).size).toBe(0);
          const doc = await db.selectFrom('documents').where('id', '=', id).select('content_text').executeTakeFirst();
          const version = await db.selectFrom('document_versions').where('document_id', '=', id).select('content_text').executeTakeFirst();
          expect.soft(doc?.content_text).toBe(read ? 'protected-body' : undefined);
          expect.soft(version?.content_text).toBe(read ? 'protected-history' : undefined);
          const update = await db.updateTable('documents').set({ title: 'protected-title' }).where('id', '=', id).executeTakeFirst();
          expect.soft(update.numUpdatedRows).toBe(edit ? 1n : 0n);
        });
        for (const suffix of ['', '/versions', '/versions/1']) {
          const res = await request(app).get(path(id) + suffix).set(auth(i));
          if (!read) {
            expect.soft([403, 404]).toContain(res.status);
            expect.soft(res.text).not.toContain('protected-');
          } else {
            expect(res.status).toBe(200);
            if (suffix) expect(res.text).toContain('protected-history');
            else expect.soft(res.body.capabilities).toMatchObject({ canEdit: edit, canRead: true,
              canManagePermissions: edit && i <= 2, canArchive: edit && i <= 1, canMove: edit && i <= 2 });
          }
        }
      });
    }
  }

  it('allows creator ACL management without self-promotion or control over privileged members', async () => {
    const acl = path(documents[0]) + '/permissions';
    await request(app).get(acl).set(auth(2)).expect(200);
    for (const i of [0, 1, 2]) {
      await request(app).put(acl + '/' + users[i].id).set(auth(2)).send({ role: 'editor' }).expect(403);
    }
    await request(app).put(acl + '/' + users[3].id).set(auth(2)).send({ role: 'editor' }).expect(200);
    await request(app).delete(acl + '/' + users[3].id).set(auth(2)).expect(200);
    await request(app).get(acl).set(auth(3)).expect(403);
  });

  it('requires owner recovery of a restricted admin', async () => {
    const acl = path(documents[2]) + '/permissions';
    await request(app).get(acl).set(auth(1)).expect(403);
    await request(app).delete(acl + '/' + users[1].id).set(auth(1)).expect(403);
    await request(app).delete(acl + '/' + users[1].id).set(auth(0)).expect(200);
    await request(app).get(acl).set(auth(1)).expect(200);
    await request(app).put(acl + '/' + users[1].id).set(auth(0)).send({ role: 'viewer' }).expect(200);
  });

  it('denies related rows and excludes hidden parents from projections', async () => {
    const id = documents[1];
    await withSystemContext(async db => {
      await db.updateTable('documents').set({ title: 'invisible-parent', content_text: 'invisible-text' })
        .where('id', '=', id).execute();
      await db.updateTable('documents').set({ parent_id: id }).where('id', '=', documents[0]).execute();
      await db.insertInto('comments').values({ document_id: id, workspace_id: ws, author_id: users[0].id,
        content: 'hidden', anchor_position: Buffer.from('test'), parent_id: null, resolved: false }).execute();
      await db.insertInto('ai_suggestions').values({ document_id: id, workspace_id: ws, type: 'tags',
        content: '{}', status: 'pending', model_id: 'test', provider: 'test',
        prompt_hash: null, resolved_by: null, resolved_at: null }).execute();
    });
    for (const i of [0, 1]) {
      await createScopedDb(users[i].id).execute(async db => {
        for (const table of ['comments', 'ai_suggestions'] as const) {
          expect(await db.selectFrom(table).select('id').where('document_id', '=', id).execute()).toHaveLength(i ? 0 : 1);
        }
      });
    }
    const list = await request(app).get('/api/v1/workspaces/' + ws + '/documents').set(auth(1)).expect(200);
    expect(list.text).not.toContain('invisible-');
    expect(list.text).toContain(documents[0]);
    const tree = await getDocumentTree(createScopedDb(users[1].id), ws);
    expect(tree.some(node => node.id === documents[0])).toBe(true);
    expect(JSON.stringify(tree)).not.toContain('invisible-');
  });

  it('blocks membership self-assignment', async () => {
    await expect(createScopedDb(users[4].id).execute(async db => {
      await db.insertInto('workspace_members').values({ workspace_id: ws, user_id: users[4].id, role: 'owner' }).execute();
      throw new Error('unexpected insert, rolling back');
    })).rejects.toMatchObject({ code: '42501' });
  });

  it('binds a synchronized handle to one user, document and connection', async () => {
    const session = await liveEdit(app, users[0].token, ws, documents[0]);
    const patch = (i: number, j: number) => request(app).patch(path(documents[j])).set(auth(i))
      .set('X-Edit-Session', session.handle).send({ title: 'Session test' });
    await patch(1, 0).expect(403);
    await patch(0, 3).expect(403);
    await patch(0, 0).expect(200);
    await session.close();
    await patch(0, 0).expect(403);
  });

  it('rejects a still-open session after a downgrade', async () => {
    const session = await liveEdit(app, users[2].token, ws, documents[0]);
    const acl = path(documents[0]) + '/permissions/' + users[2].id;
    await request(app).put(acl).set(auth(0)).send({ role: 'viewer' }).expect(200);
    await request(app).patch(path(documents[0])).set(auth(2)).set('X-Edit-Session', session.handle)
      .send({ contentText: 'revoked' }).expect(403);
    await session.close();
    await request(app).delete(acl).set(auth(0)).expect(200);
  });

  it('rejects title changes without a live proof', async () => {
    await request(app).patch(path(documents[0])).set(auth(0)).send({ title: 'unverified' }).expect(403);
  });
});
