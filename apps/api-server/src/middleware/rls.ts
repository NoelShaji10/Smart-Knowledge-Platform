import { Request, Response, NextFunction } from 'express';
import { createScopedDb } from '@knowledge/database';

export function rlsMiddleware(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) {
    next();
    return;
  }

  const { userId, sessionId, accessExpiresAt } = req.user;
  req.db = createScopedDb(userId, { ipAddress: req.ip, userAgent: req.get('user-agent') }, { sessionId, accessExpiresAt });
  next();
}
