import type { AuthenticatedUser } from './auth';
import type { WorkspaceRole, DocumentRole } from '@knowledge/types';
import type { ScopedDb } from '@knowledge/database';
import type { DocumentCapabilities } from '../lib/document-permission-service';

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      db?: ScopedDb;
      workspaceRole?: WorkspaceRole;
      workspaceId?: string;
      documentRole?: WorkspaceRole | DocumentRole;
      documentCapabilities?: DocumentCapabilities;
      documentId?: string;
    }
  }
}
