import { documentAccess, lockAccessRevision, lockActiveSession } from '@knowledge/database';
import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { getEnv } from '@knowledge/config';
import { getRedisClient } from '@knowledge/redis';
import { authMiddleware } from '../middleware/auth';
import { rlsMiddleware } from '../middleware/rls';
import { rateLimiter } from '../middleware/rate-limiter';
import { emitAuditEvent } from '../lib/audit';

export const wsTicketRouter: Router = Router();

const env = getEnv();

const ticketRequestSchema = z.object({
  workspaceId: z.string().uuid(),
  documentId: z.string().uuid(),
});

wsTicketRouter.post(
  '/api/v1/ws/ticket',
  authMiddleware,
  rlsMiddleware,
  rateLimiter({
    keyPrefix: 'ws_ticket',
    windowSeconds: env.RATE_LIMIT_WINDOW_SECONDS,
    maxRequests: env.RATE_LIMIT_WS_TICKET,
    failClosed: true, // Safeguard: fail closed if Redis is unavailable for ticket issuance
  }),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { workspaceId, documentId } = ticketRequestSchema.parse(req.body);
      const userId = req.user!.userId;

      const accessRevision = await req.db!.execute(async db => {
        if (!await lockActiveSession(db, req.user!)) return null;
        const revision = await lockAccessRevision(db, workspaceId);
        const access = await documentAccess(db, workspaceId, [documentId]);
        return access.get(documentId)?.capabilities.canRead ? revision : null;
      });
      if (!accessRevision) {
        res.status(403).json({ error: 'Document access denied' });
        return;
      }

      // Generate 32-byte opaque random ticket
      const ticket = crypto.randomBytes(32).toString('hex');
      const redis = getRedisClient();

      const ticketData = {
        sessionId: req.user!.sessionId,
        accessExpiresAt: req.user!.accessExpiresAt,
        accessRevision,
        userId,
        workspaceId,
        documentId,
      };

      // Store in Redis with 30-second TTL
      await redis.setex(`ws_ticket:${ticket}`, 30, JSON.stringify(ticketData));

      // Redis cannot participate in the SQL transaction. Pin both columns of
      // the partitioned primary key across retries, including lost commit replies.
      const retryIdentity = { id: crypto.randomUUID(), created_at: new Date() };
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await req.db!.execute(trx => emitAuditEvent(trx, {
            workspaceId, actorId: userId, action: 'ws.ticket.issued',
            resourceType: 'document', resourceId: documentId,
            ipAddress: req.ip, userAgent: req.get('user-agent'), retryIdentity,
          }));
          break;
        } catch (error) {
          if (attempt === 3) {
            await redis.del(`ws_ticket:${ticket}`).catch(() => undefined);
            throw error;
          }
        }
      }

      res.json({ ticket });
    } catch (err) {
      next(err);
    }
  },
);
