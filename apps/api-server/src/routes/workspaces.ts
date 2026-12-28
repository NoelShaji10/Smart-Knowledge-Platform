import { notifyAccessChange } from '@knowledge/redis';
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { WorkspaceRole } from '@knowledge/types';
import { authMiddleware } from '../middleware/auth';
import { rlsMiddleware } from '../middleware/rls';
import { requireWorkspace } from '../middleware/require-workspace';
import {
  createWorkspace,
  getUserWorkspaces,
  getWorkspaceById,
  updateWorkspace,
  deleteWorkspace,
  getWorkspaceMembers,
  addWorkspaceMember,
  changeWorkspaceMemberRole,
  removeWorkspaceMember,
} from '../lib/workspace-service';

export const workspaceRouter: Router = Router();

// Apply auth + rls middleware to all workspace endpoints
workspaceRouter.use('/api/v1/workspaces', authMiddleware, rlsMiddleware);

const createWorkspaceSchema = z.object({
  name: z.string().min(1).max(100),
});

const updateWorkspaceSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  settings: z.record(z.unknown()).optional(),
});

const addMemberSchema = z.object({
  email: z.string().email(),
  role: z.enum(['admin', 'editor', 'viewer']),
});

const changeRoleSchema = z.object({
  role: z.enum(['admin', 'editor', 'viewer']),
});

// Create workspace (any authed user)
workspaceRouter.post('/api/v1/workspaces', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name } = createWorkspaceSchema.parse(req.body);
    const userId = req.user!.userId;

    const workspace = await createWorkspace(req.db!, userId, name);

    res.status(201).json({ workspace });
  } catch (err) {
    next(err);
  }
});

// List workspaces for user
workspaceRouter.get('/api/v1/workspaces', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const workspaces = await getUserWorkspaces(req.db!);
    res.json({ workspaces });
  } catch (err) {
    next(err);
  }
});

// Get workspace details
workspaceRouter.get(
  '/api/v1/workspaces/:workspaceId',
  requireWorkspace('viewer'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspace = await getWorkspaceById(req.db!, req.params.workspaceId);
      if (!workspace) {
        res.status(404).json({ error: 'Workspace not found' });
        return;
      }
      res.json({ workspace, userRole: req.workspaceRole });
    } catch (err) {
      next(err);
    }
  },
);

// Update workspace (admin+)
workspaceRouter.patch(
  '/api/v1/workspaces/:workspaceId',
  requireWorkspace('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const updates = updateWorkspaceSchema.parse(req.body);
      const workspace = await updateWorkspace(req.db!, req.params.workspaceId, updates);

      res.json({ workspace });
    } catch (err) {
      next(err);
    }
  },
);

// Delete workspace (owner only)
workspaceRouter.delete(
  '/api/v1/workspaces/:workspaceId',
  requireWorkspace('owner'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = req.params.workspaceId;

      await deleteWorkspace(req.db!, workspaceId);
      notifyAccessChange(req.params.workspaceId);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  },
);

// List workspace members (viewer+)
workspaceRouter.get(
  '/api/v1/workspaces/:workspaceId/members',
  requireWorkspace('viewer'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const members = await getWorkspaceMembers(req.db!, req.params.workspaceId);
      res.json({ members });
    } catch (err) {
      next(err);
    }
  },
);

// Add member to workspace (admin+)
workspaceRouter.post(
  '/api/v1/workspaces/:workspaceId/members',
  requireWorkspace('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { email, role } = addMemberSchema.parse(req.body);

      if (req.workspaceRole === 'admin' && role === 'admin') {
        res.status(403).json({ error: 'Only workspace owners can add admin members' });
        return;
      }

      const result = await addWorkspaceMember(req.db!, req.params.workspaceId, email, role as WorkspaceRole);
      notifyAccessChange(req.params.workspaceId);

      res.status(201).json({ member: result });
    } catch (err) {
      next(err);
    }
  },
);

// Change member role (admin+)
workspaceRouter.patch(
  '/api/v1/workspaces/:workspaceId/members/:userId',
  requireWorkspace('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { role } = changeRoleSchema.parse(req.body);
      const targetUserId = req.params.userId;

      const result = await changeWorkspaceMemberRole(
        req.db!,
        req.params.workspaceId,
        targetUserId,
        role as WorkspaceRole,
        req.workspaceRole!,
      );
      notifyAccessChange(req.params.workspaceId);

      res.json({ member: result });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  },
);

// Remove member (admin+)
workspaceRouter.delete(
  '/api/v1/workspaces/:workspaceId/members/:userId',
  requireWorkspace('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetUserId = req.params.userId;

      await removeWorkspaceMember(
        req.db!,
        req.params.workspaceId,
        targetUserId,
        req.user!.userId,
      );
      notifyAccessChange(req.params.workspaceId);

      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  },
);
