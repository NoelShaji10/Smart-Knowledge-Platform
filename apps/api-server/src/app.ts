import express, { Express } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { getEnv, observe } from '@knowledge/config';
import { healthRouter } from './routes/health';
import { authRouter } from './routes/auth';
import { workspaceRouter } from './routes/workspaces';
import { documentRouter } from './routes/documents';
import { wsTicketRouter } from './routes/ws-ticket';
import { invitationRouter } from './routes/invitations';
import { errorHandler } from './middleware/error-handler';

export function createApiApp(): Express {
  const app = express();

  const proxy = getEnv().TRUSTED_PROXY_IP;
  if (proxy) app.set('trust proxy', (ip: string, hop: number) =>
    hop === 0 && (ip === proxy || ip === '::ffff:' + proxy));
  app.use((req, res, next) => {
    const start = performance.now();
    res.once('finish', () => {
      observe('httpMs', performance.now() - start);
      observe(res.statusCode >= 500 ? 'httpServerError' : res.statusCode >= 400 ? 'httpClientError' : 'httpOk');
      if (res.statusCode >= 400 && req.originalUrl.split('?')[0] === '/api/v1/ws/ticket') observe('ticketDenied');
    });
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== new URL(getEnv().WEB_APP_URL).origin) {
      res.status(403).json({ error: 'Origin denied' });
      return;
    }
    next();
  });
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use(healthRouter);
  app.use(authRouter);
  // Invitation routes rate-limit signed identities before session DB access.
  app.use(invitationRouter);
  app.use(workspaceRouter);
  app.use(documentRouter);
  app.use(wsTicketRouter);

  // 404 handler for unmatched API routes
  app.use((_req, res) => {
    res.status(404).json({ error: 'Endpoint not found', code: 'NOT_FOUND' });
  });

  app.use(errorHandler);

  return app;
}
