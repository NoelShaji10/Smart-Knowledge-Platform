import { emitAuditEvent } from './audit';
import crypto from 'crypto';
import { Kysely } from 'kysely';
import { Database, ScopedDb, withSystemContext } from '@knowledge/database';
import { WorkspaceRole } from '@knowledge/types';

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export async function createWorkspace(
  db: ScopedDb | Kysely<Database>,
  userId: string,
  name: string,
) {
  const baseSlug = slugify(name) || 'workspace';
  const uniqueSlug = `${baseSlug}-${crypto.randomBytes(4).toString('hex')}`;
  const workspaceId = crypto.randomUUID();

  return withSystemContext(async (systemDb) => {
    const workspace = await systemDb
      .insertInto('workspaces')
      .values({
        id: workspaceId,
        name: name.trim(),
        slug: uniqueSlug,
        settings: '{}',
      })
      .returning(['id', 'name', 'slug', 'settings', 'created_at'])
      .executeTakeFirstOrThrow();

    await systemDb
      .insertInto('workspace_members')
      .values({
        workspace_id: workspace.id,
        user_id: userId,
        role: 'owner',
      })
      .execute();

    await emitAuditEvent(systemDb, {
      ...('userId' in db ? db.auditContext : {}), workspaceId, actorId: userId,
      action: 'workspace.created', resourceType: 'workspace', resourceId: workspaceId,
      metadata: { name: workspace.name, slug: workspace.slug },
    });
    return workspace;
  });
}

export async function getUserWorkspaces(scopedDb: ScopedDb) {
  return scopedDb.execute(async (db) => {
    return db
      .selectFrom('workspaces')
      .innerJoin('workspace_members', 'workspace_members.workspace_id', 'workspaces.id')
      .where('workspace_members.user_id', '=', scopedDb.userId)
      .select([
        'workspaces.id',
        'workspaces.name',
        'workspaces.slug',
        'workspaces.settings',
        'workspace_members.role',
        'workspaces.created_at',
      ])
      .execute();
  });
}

export async function getWorkspaceById(scopedDb: ScopedDb, workspaceId: string) {
  return scopedDb.execute(async (db) => {
    return db
      .selectFrom('workspaces')
      .where('id', '=', workspaceId)
      .selectAll()
      .executeTakeFirst();
  });
}

export async function updateWorkspace(
  scopedDb: ScopedDb,
  workspaceId: string,
  updates: { name?: string; settings?: Record<string, unknown> },
) {
  return scopedDb.execute(async (db) => {
    const setValues: Record<string, unknown> = {
      updated_at: new Date(),
    };
    if (updates.name) setValues.name = updates.name.trim();
    if (updates.settings) setValues.settings = JSON.stringify(updates.settings);

    const updated = await db
      .updateTable('workspaces')
      .set(setValues)
      .where('id', '=', workspaceId)
      .returning(['id', 'name', 'slug', 'settings', 'updated_at'])
      .executeTakeFirstOrThrow();
    await emitAuditEvent(db, {
      ...scopedDb.auditContext, workspaceId, actorId: scopedDb.userId,
      action: 'workspace.settings.updated', resourceType: 'workspace', resourceId: workspaceId,
      metadata: updates,
    });
    return updated;
  });
}

export async function deleteWorkspace(scopedDb: ScopedDb, workspaceId: string) {
  return scopedDb.execute(async (db) => {
    const owner = await db.selectFrom('workspace_members').where('workspace_id', '=', workspaceId)
      .where('user_id', '=', scopedDb.userId).where('role', '=', 'owner').select('user_id').executeTakeFirst();
    if (!owner) throw new Error('Workspace owner required');
    await emitAuditEvent(db, {
      ...scopedDb.auditContext, workspaceId, actorId: scopedDb.userId,
      action: 'workspace.deleted', resourceType: 'workspace', resourceId: workspaceId,
    });
    const result = await db.deleteFrom('workspaces').where('id', '=', workspaceId).executeTakeFirst();
    if (!result.numDeletedRows) throw new Error('Workspace not found');
  });
}

export async function getWorkspaceMembers(scopedDb: ScopedDb, workspaceId: string) {
  return scopedDb.execute(async (db) => {
    return db
      .selectFrom('workspace_members')
      .innerJoin('users', 'users.id', 'workspace_members.user_id')
      .where('workspace_members.workspace_id', '=', workspaceId)
      .select([
        'users.id',
        'users.email',
        'users.display_name',
        'users.avatar_url',
        'workspace_members.role',
        'workspace_members.created_at',
      ])
      .execute();
  });
}

export async function addWorkspaceMember(
  scopedDb: ScopedDb,
  workspaceId: string,
  email: string,
  role: WorkspaceRole,
) {
  const user = await withSystemContext(async (sysDb) => {
    return await sysDb
      .selectFrom('users')
      .where('email', '=', email.trim().toLowerCase())
      .select(['id', 'email', 'display_name'])
      .executeTakeFirst();
  });

  if (!user) {
    throw new Error('User not found with provided email');
  }

  return scopedDb.execute(async (db) => {
    const existing = await db
      .selectFrom('workspace_members')
      .where('workspace_id', '=', workspaceId)
      .where('user_id', '=', user.id)
      .select(['role'])
      .executeTakeFirst();

    if (existing) {
      throw new Error('User is already a member of this workspace');
    }

    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: workspaceId,
        user_id: user.id,
        role,
      })
      .execute();

    await emitAuditEvent(db, {
      ...scopedDb.auditContext, workspaceId, actorId: scopedDb.userId, action: 'workspace.member.added',
      resourceType: 'user', resourceId: user.id, metadata: { email: user.email, role },
    });
    return { user, role };
  });
}

export async function changeWorkspaceMemberRole(
  scopedDb: ScopedDb,
  workspaceId: string,
  targetUserId: string,
  newRole: WorkspaceRole,
  actorRole: WorkspaceRole,
) {
  return scopedDb.execute(async (db) => {
    const targetMember = await db
      .selectFrom('workspace_members')
      .where('workspace_id', '=', workspaceId)
      .where('user_id', '=', targetUserId)
      .select(['role'])
      .executeTakeFirst();

    if (!targetMember) {
      throw new Error('Member not found');
    }

    if (targetMember.role === 'owner') {
      throw new Error('Cannot change the role of the workspace owner');
    }

    if (newRole === 'owner') {
      throw new Error('Cannot promote member to owner. Ownership transfer is a separate operation.');
    }

    // HIGH 4 RBAC Escalation Fix: Admin cannot modify an admin or assign admin role
    if (actorRole === 'admin' && (targetMember.role === 'admin' || newRole === 'admin')) {
      throw new Error('Only the workspace owner can modify or assign admin memberships');
    }

    const changed = await db
      .updateTable('workspace_members')
      .set({ role: newRole })
      .where('workspace_id', '=', workspaceId)
      .where('user_id', '=', targetUserId)
      .executeTakeFirst();
    if (!changed.numUpdatedRows) throw new Error('Member update denied');
    await emitAuditEvent(db, {
      ...scopedDb.auditContext, workspaceId, actorId: scopedDb.userId, action: 'workspace.member.role_changed',
      resourceType: 'user', resourceId: targetUserId, metadata: { newRole },
    });
    return { userId: targetUserId, role: newRole };
  });
}

export async function removeWorkspaceMember(
  scopedDb: ScopedDb,
  workspaceId: string,
  targetUserId: string,
  actorUserId: string,
) {
  return scopedDb.execute(async (db) => {
    const targetMember = await db
      .selectFrom('workspace_members')
      .where('workspace_id', '=', workspaceId)
      .where('user_id', '=', targetUserId)
      .select(['role'])
      .executeTakeFirst();

    if (!targetMember) {
      throw new Error('Member not found');
    }

    if (targetMember.role === 'owner') {
      throw new Error('Cannot remove the workspace owner from the workspace');
    }

    // HIGH 4 RBAC Escalation Fix: Only owner can remove an admin (unless admin removing self)
    if (actorUserId !== targetUserId && targetMember.role === 'admin') {
      const actorMember = await db
        .selectFrom('workspace_members')
        .where('workspace_id', '=', workspaceId)
        .where('user_id', '=', actorUserId)
        .select(['role'])
        .executeTakeFirst();

      if (actorMember?.role !== 'owner') {
        throw new Error('Only the workspace owner can remove an admin');
      }
    }

    // Capture the actor before a self-removal loses workspace membership.
    await emitAuditEvent(db, {
      ...scopedDb.auditContext, workspaceId, actorId: scopedDb.userId, action: 'workspace.member.removed',
      resourceType: 'user', resourceId: targetUserId,
    });
    const removed = await db
      .deleteFrom('workspace_members')
      .where('workspace_id', '=', workspaceId)
      .where('user_id', '=', targetUserId)
      .executeTakeFirst();
    if (!removed.numDeletedRows) throw new Error('Member removal denied');
  });
}
