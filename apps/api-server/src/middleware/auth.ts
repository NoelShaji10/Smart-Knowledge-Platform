import { Request, Response, NextFunction } from 'express';
import { verifyAccessToken } from '@knowledge/auth';
import { lockActiveSession, withUserContext, type SessionProof } from '@knowledge/database';

export interface AuthenticatedUser extends SessionProof {
  userId: string;
  email: string;
  emailVerified: boolean;
  workspaces: Array<{ id: string; role: string }>;
}

export async function authMiddleware(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid authorization header' });
    return;
  }

  const token = authHeader.substring(7);
  let payload;
  try {
    payload = verifyAccessToken(token);
    if (!payload.sub || !payload.exp || typeof payload.sid !== 'string') throw new Error('Missing session');
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }
  const proof = { sessionId: payload.sid, accessExpiresAt: payload.exp * 1000 };
  try {
    if (!await withUserContext(payload.sub, db => lockActiveSession(db, proof))) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }
    req.user = {
      ...proof,
      userId: payload.sub as string,
      email: payload.email as string,
      emailVerified: Boolean(payload.email_verified),
      workspaces: (payload.workspaces as Array<{ id: string; role: string }>) || [],
    };
  } catch {
    res.status(503).json({ error: 'Session verification unavailable' });
    return;
  }
  next();
}
