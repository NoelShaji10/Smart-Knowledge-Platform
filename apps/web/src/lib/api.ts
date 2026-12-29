import { setReadSession, sessionFromToken, activeAccount, invalidate } from './read-cache';
export interface User {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string;
  emailVerified?: boolean;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  settings?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceMember {
  user_id: string;
  workspace_id: string;
  role: 'owner' | 'admin' | 'editor' | 'viewer';
  created_at: string;
  user?: User;
}

export interface AuthResponse {
  user: User;
  accessToken: string;
}

export interface RefreshResponse {
  accessToken: string;
}

export interface WorkspacesResponse {
  workspaces: Workspace[];
}

export interface WorkspaceResponse {
  workspace: Workspace;
  userRole: 'owner' | 'admin' | 'editor' | 'viewer';
}

export interface WorkspaceMemberListItem {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  role: 'owner' | 'admin' | 'editor' | 'viewer';
  created_at: string;
}

export type EmailDeliveryStatus =
  | 'not_requested'
  | 'queued'
  | 'processing'
  | 'accepted_by_provider'
  | 'failed'
  | 'permanently_failed';

export interface WorkspaceInvitation {
  id: string;
  workspace_id: string;
  inviter_id: string;
  invitee_email: string | null;
  role: 'admin' | 'editor' | 'viewer';
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expires_at: string;
  created_at: string;
  accepted_at?: string | null;
  accepted_by?: string | null;
  inviter_name?: string | null;
  inviter_email?: string | null;
  email_delivery_status?: EmailDeliveryStatus;
  email_queued_at?: string | null;
  email_sent_at?: string | null;
  email_last_attempt_at?: string | null;
  email_delivery_attempts?: number;
  email_failure_reason?: string | null;
}

export interface CreateInvitationResponse {
  invitation: WorkspaceInvitation;
  rawToken: string;
}

export interface ResendInvitationResponse {
  invitation: WorkspaceInvitation;
  rawToken: string;
}

export interface PublicInvitationDetails {
  workspaceName: string;
  inviterName: string;
  role: 'admin' | 'editor' | 'viewer';
  expiresAt: string;
  isEmailBound: boolean;
  maskedEmail: string | null;
}

export interface AcceptInvitationResponse {
  status: 'accepted' | 'already_member';
  workspaceId: string;
  role: 'owner' | 'admin' | 'editor' | 'viewer';
}

export class ApiError extends Error {
  status: number;
  data?: unknown;

  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || '';

// Memory only. Never include a session handle in a URL or persisted document.
const editHandles = new Map<string, string>();
export function registerEditSession(workspaceId: string, documentId: string, handle: string) {
  const key = workspaceId + '/' + documentId;
  editHandles.set(key, handle);
  return () => {
    if (editHandles.get(key) === handle) editHandles.delete(key);
  };
}

let sessionEpoch = 0;
const pendingVersions = new Map<string, { id: string; busy: boolean }>();
let inMemoryAccessToken: string | null = null;
let refreshPromise: Promise<string> | null = null;
let authStateListeners: Array<() => void> = [];

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setAccessToken(token: string | null): void {
  const before = sessionFromToken(inMemoryAccessToken);
  const after = sessionFromToken(token);
  if (!token || before?.account !== after?.account) {
    sessionEpoch++;
    pendingVersions.clear();
    editHandles.clear();
    refreshPromise = null;
  }
  inMemoryAccessToken = token;
  setReadSession(token, () => {
    setAccessToken(null);
    notifyAuthFailure();
  });
}

export function onAuthFailure(listener: () => void): () => void {
  authStateListeners.push(listener);
  return () => {
    authStateListeners = authStateListeners.filter((l) => l !== listener);
  };
}

function notifyAuthFailure(): void {
  for (const listener of authStateListeners) {
    try {
      listener();
    } catch {
      // Ignore listener errors
    }
  }
}

/**
 * Single-flight concurrency-safe token refresh mechanism.
 * If multiple API calls receive 401 simultaneously, only ONE refresh request is issued.
 */
export async function refreshAccessTokenSingleFlight(): Promise<string> {
  if (refreshPromise) {
    return refreshPromise;
  }

  const epoch = sessionEpoch;
  refreshPromise = (async () => {
    try {
      let res: Response;
      try {
        res = await fetch(`${API_BASE_URL}/api/v1/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
        });
      } catch (err) {
        throw new ApiError('Network error or server unavailable', 0, err);
      }

      if (!res.ok) {
        let errMessage = 'Failed to refresh token';
        try {
          const errJson = await res.json();
          if (errJson?.error) errMessage = errJson.error;
        } catch {
          // Ignore JSON parse failure
        }
        throw new ApiError(errMessage, res.status);
      }

      const data: RefreshResponse = await res.json();
      if (epoch !== sessionEpoch) throw new ApiError('Session changed', 401);
      const account = activeAccount();
      if (account && sessionFromToken(data.accessToken)?.account !== account) {
        throw new ApiError('Account changed', 401);
      }
      setAccessToken(data.accessToken);
      return data.accessToken;
    } catch (error) {
      if (epoch !== sessionEpoch) throw error;
      setAccessToken(null);
      if (error instanceof ApiError && error.status === 401) {
        notifyAuthFailure();
      }
      throw error;
    }
  })();

  const flight = refreshPromise;
  try { return await flight; }
  finally { if (refreshPromise === flight) refreshPromise = null; }
}

export interface ApiRequestOptions extends RequestInit {
  timeoutMs?: number;
}

export function isAbortError(err: unknown): boolean {
  return (err as Error)?.name === 'AbortError';
}

export function isRetryableError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return (
      err.status === 0 ||
      err.status === 408 ||
      err.status === 429 ||
      err.status === 502 ||
      err.status === 503 ||
      err.status === 504
    );
  }
  return false;
}

export interface RetryOptions {
  maxRetries?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  shouldRetry?: (err: unknown) => boolean;
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 3;
  const initialDelayMs = options.initialDelayMs ?? 300;
  const maxDelayMs = options.maxDelayMs ?? 3000;
  const shouldRetry = options.shouldRetry ?? isRetryableError;

  let attempt = 0;
  let delay = initialDelayMs;

  for (;;) {
    try {
      return await fn();
    } catch (err) {
      attempt++;
      if (isAbortError(err) || attempt > maxRetries || !shouldRetry(err)) {
        throw err;
      }
      const jitter = 0.8 + Math.random() * 0.4;
      const sleepMs = Math.min(maxDelayMs, Math.round(delay * jitter));
      await new Promise((res) => setTimeout(res, sleepMs));
      delay = Math.min(maxDelayMs, delay * 2);
    }
  }
}

export async function apiRequest<T>(
  endpoint: string,
  options: ApiRequestOptions = {},
  isRetry = false,
): Promise<T> {
  const requestEpoch = sessionEpoch;
  const url = `${API_BASE_URL}${endpoint}`;
  const headers = new Headers(options.headers || {});

  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (inMemoryAccessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }

  // Setup abort controller and optional timeout
  let timeoutId: NodeJS.Timeout | null = null;
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timeoutMs = options.timeoutMs;
  if (typeof timeoutMs === 'number' && timeoutMs > 0) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const fetchOptions: RequestInit = {
    ...options,
    headers,
    credentials: 'include',
    signal: controller.signal,
  };

  let response: Response;
  try {
    response = await fetch(url, fetchOptions);
  } catch (err) {
    if (timedOut) {
      throw new ApiError(`Request timed out after ${timeoutMs}ms`, 408);
    }
    if ((err as Error)?.name === 'AbortError') {
      throw err;
    }
    throw new ApiError('Network error or server unavailable', 0, err);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }

  if (requestEpoch !== sessionEpoch) throw new ApiError('Session changed', 401);
  const denied = endpoint.match(/^\/api\/v1\/workspaces\/([^/?]+)(?:\/documents(?:\/([^/?]+))?)?(?:\?|$)/);
  if (denied && (response.status === 403 || response.status === 404) && (options.method || 'GET') === 'GET') {
    const account = activeAccount();
    if (account) invalidate({ account, workspace: denied[1], document: denied[2] });
  }

  if (response.status === 401 && !isRetry && endpoint !== '/api/v1/auth/refresh' && endpoint !== '/api/v1/auth/login') {
    const newToken = await refreshAccessTokenSingleFlight();
    headers.set('Authorization', `Bearer ${newToken}`);
    return apiRequest<T>(endpoint, { ...options, headers }, true);
  }

  if (!response.ok) {
    let errorMessage = `HTTP ${response.status} Error`;
    let errorData: unknown = null;
    try {
      errorData = await response.json();
      if (typeof errorData === 'object' && errorData !== null && 'error' in errorData) {
        errorMessage = String((errorData as { error: unknown }).error);
      }
    } catch {
      // Ignore json parsing error
    }
    throw new ApiError(errorMessage, response.status, errorData);
  }

  // Support 204 No Content
  if (response.status === 204) {
    return {} as T;
  }

  return response.json() as Promise<T>;
}

// A response can be lost after the server commits. Retain the intent across
// retries in this authenticated tab, including a remount of the history panel.
async function versionRequest<T>(endpoint: string): Promise<T> {
  const intent = pendingVersions.get(endpoint) ?? { id: crypto.randomUUID(), busy: false };
  if (intent.busy) throw new ApiError('Version request already in progress', 409);
  pendingVersions.set(endpoint, intent);
  intent.busy = true;
  try {
    const result = await apiRequest<T>(endpoint, {
      method: 'POST', headers: { 'Idempotency-Key': intent.id },
    });
    if (pendingVersions.get(endpoint) === intent) pendingVersions.delete(endpoint);
    return result;
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500 &&
        error.status !== 408 && pendingVersions.get(endpoint) === intent) pendingVersions.delete(endpoint);
    throw error;
  } finally {
    intent.busy = false;
  }
}

export interface Document {
  id: string;
  workspace_id: string;
  parent_id: string | null;
  title: string;
  content_text: string;
  snapshot_key?: string | null;
  snapshot_version?: number;
  is_archived?: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface DocumentCapabilities {
  canRead: boolean;
  canEdit: boolean;
  canMove: boolean;
  canArchive: boolean;
  canManagePermissions: boolean;
}

export interface DocumentResponse {
  document: Document;
  effectiveRole: 'editor' | 'viewer' | 'none';
  capabilities: DocumentCapabilities;
}

export interface DocumentVersion {
  id: string;
  document_id: string;
  version_number: number;
  snapshot_key: string | null;
  content_text: string;
  title: string;
  created_by: string | null;
  creator_name?: string | null;
  creator_email?: string | null;
  trigger: 'manual' | 'auto_interval' | 'session_end' | 'restore';
  created_at: string;
}

export interface DocumentPermissionOverride {
  id: string;
  email: string;
  display_name: string;
  role: 'editor' | 'viewer' | 'none';
  workspace_role?: 'owner' | 'admin' | 'editor' | 'viewer';
  granted_by: string;
  created_at: string;
}

export const api = {
  login: (data: { email: string; password: string }) =>
    apiRequest<AuthResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  register: (data: { displayName: string; email: string; password: string; returnUrl?: string }) =>
    apiRequest<AuthResponse & { verificationEmailSent?: boolean; message?: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  refresh: () => refreshAccessTokenSingleFlight(),

  getMe: () => apiRequest<{ user: User }>('/api/v1/auth/me', { method: 'GET' }),

  requestEmailVerification: (data?: { email?: string; returnUrl?: string }) =>
    apiRequest<{ ok: boolean; message: string; alreadyVerified?: boolean }>('/api/v1/auth/verify-email/request', {
      method: 'POST',
      body: JSON.stringify(data || {}),
    }),

  verifyEmail: (token: string) =>
    apiRequest<{ ok: boolean; message: string; emailVerified: boolean }>('/api/v1/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  logout: async () => {
    try {
      await apiRequest<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // Ignore backend errors: client session must clear unconditionally
    } finally {
      setAccessToken(null);
    }
  },

  logoutAll: async (): Promise<{ ok: boolean; remoteRevoked: boolean }> => {
    let remoteRevoked = false;
    try {
      await apiRequest<{ ok: boolean }>('/api/v1/auth/logout-all', { method: 'POST' });
      remoteRevoked = true;
    } catch {
      // Ignore backend errors: client session must clear unconditionally,
      // but remoteRevoked is false so callers can detect if remote revocation was not confirmed
      remoteRevoked = false;
    } finally {
      setAccessToken(null);
    }
    return { ok: true, remoteRevoked };
  },

  getWorkspaces: () => apiRequest<WorkspacesResponse>('/api/v1/workspaces', { method: 'GET' }),

  getWorkspace: (workspaceId: string, options?: { signal?: AbortSignal }) =>
    apiRequest<WorkspaceResponse>(`/api/v1/workspaces/${workspaceId}`, {
      method: 'GET',
      signal: options?.signal,
    }),

  listWorkspaceMembers: (workspaceId: string) =>
    apiRequest<{
      members: WorkspaceMemberListItem[];
    }>(`/api/v1/workspaces/${workspaceId}/members`, { method: 'GET' }),

  getWorkspaceMembers: (workspaceId: string, options?: { signal?: AbortSignal }) =>
    apiRequest<{
      members: WorkspaceMemberListItem[];
    }>(`/api/v1/workspaces/${workspaceId}/members`, { method: 'GET', signal: options?.signal }),

  changeWorkspaceMemberRole: (
    workspaceId: string,
    userId: string,
    role: 'admin' | 'editor' | 'viewer',
  ) =>
    apiRequest<{ member: { userId: string; role: 'admin' | 'editor' | 'viewer' } }>(
      `/api/v1/workspaces/${workspaceId}/members/${userId}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      },
    ),

  removeWorkspaceMember: (workspaceId: string, userId: string) =>
    apiRequest<{ ok: boolean }>(`/api/v1/workspaces/${workspaceId}/members/${userId}`, {
      method: 'DELETE',
    }),

  listWorkspaceInvitations: (workspaceId: string, options?: { signal?: AbortSignal }) =>
    apiRequest<{ invitations: WorkspaceInvitation[] }>(`/api/v1/workspaces/${workspaceId}/invitations`, {
      method: 'GET',
      signal: options?.signal,
    }),

  createWorkspaceInvitation: (
    workspaceId: string,
    data: { role: 'admin' | 'editor' | 'viewer'; email?: string | null; expiresInDays?: number },
  ) =>
    apiRequest<CreateInvitationResponse>(`/api/v1/workspaces/${workspaceId}/invitations`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  revokeWorkspaceInvitation: (workspaceId: string, invitationId: string) =>
    apiRequest<{ ok: boolean; message: string }>(
      `/api/v1/workspaces/${workspaceId}/invitations/${invitationId}`,
      {
        method: 'DELETE',
      },
    ),

  resendWorkspaceInvitation: (workspaceId: string, invitationId: string) =>
    apiRequest<ResendInvitationResponse>(
      `/api/v1/workspaces/${workspaceId}/invitations/${invitationId}/resend`,
      {
        method: 'POST',
      },
    ),

  resolveInvitation: (token: string, options?: { signal?: AbortSignal }) =>
    apiRequest<{ invitation: PublicInvitationDetails }>(
      `/api/v1/invitations/${encodeURIComponent(token)}`,
      {
        method: 'GET',
        signal: options?.signal,
      },
    ),

  acceptWorkspaceInvitation: (token: string) =>
    apiRequest<AcceptInvitationResponse>(
      `/api/v1/invitations/${encodeURIComponent(token)}/accept`,
      {
        method: 'POST',
      },
    ),

  createWorkspace: (name: string) =>
    apiRequest<{ workspace: Workspace }>('/api/v1/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  listDocuments: (
    workspaceId: string,
    params?: { parentId?: string | null; includeArchived?: boolean; signal?: AbortSignal },
  ) => {
    const query = new URLSearchParams();
    if (params?.parentId !== undefined) {
      query.set('parentId', params.parentId === null ? 'null' : params.parentId);
    }
    if (params?.includeArchived) {
      query.set('includeArchived', 'true');
    }
    const queryString = query.toString() ? `?${query.toString()}` : '';
    return apiRequest<{ documents: Document[] }>(`/api/v1/workspaces/${workspaceId}/documents${queryString}`, {
      method: 'GET',
      signal: params?.signal,
    });
  },

  createDocument: (workspaceId: string, data: { title?: string; parentId?: string | null; contentText?: string }) =>
    apiRequest<{ document: Document }>(`/api/v1/workspaces/${workspaceId}/documents`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  getDocument: (workspaceId: string, documentId: string, options?: { signal?: AbortSignal }) =>
    apiRequest<DocumentResponse>(`/api/v1/workspaces/${workspaceId}/documents/${documentId}`, {
      method: 'GET',
      signal: options?.signal,
    }),

  updateDocument: (workspaceId: string, documentId: string, data: { title?: string; contentText?: string }) => {
    const handle = editHandles.get(workspaceId + '/' + documentId);
    if (!handle) return Promise.reject(new ApiError('Connect to the document before editing', 403));
    return apiRequest<{ document: Document }>(`/api/v1/workspaces/${workspaceId}/documents/${documentId}`, {
      method: 'PATCH',
      headers: handle ? { 'X-Edit-Session': handle } : undefined,
      redirect: 'error',
      body: JSON.stringify(data),
    });
  },

  moveDocument: (workspaceId: string, documentId: string, parentId: string | null) =>
    apiRequest<{ document: Document }>(`/api/v1/workspaces/${workspaceId}/documents/${documentId}/move`, {
      method: 'POST',
      body: JSON.stringify({ parentId }),
    }),

  archiveDocument: (workspaceId: string, documentId: string) =>
    apiRequest<{ document: Document }>(`/api/v1/workspaces/${workspaceId}/documents/${documentId}/archive`, {
      method: 'POST',
    }),

  restoreDocument: (workspaceId: string, documentId: string) =>
    apiRequest<{ document: Document }>(`/api/v1/workspaces/${workspaceId}/documents/${documentId}/restore`, {
      method: 'POST',
    }),

  listDocumentPermissions: (workspaceId: string, documentId: string) =>
    apiRequest<{ permissions: DocumentPermissionOverride[] }>(
      `/api/v1/workspaces/${workspaceId}/documents/${documentId}/permissions`,
      { method: 'GET' },
    ),

  setDocumentPermission: (
    workspaceId: string,
    documentId: string,
    targetUserId: string,
    role: 'editor' | 'viewer' | 'none',
  ) =>
    apiRequest<{ permission: DocumentPermissionOverride }>(
      `/api/v1/workspaces/${workspaceId}/documents/${documentId}/permissions/${targetUserId}`,
      {
        method: 'PUT',
        body: JSON.stringify({ role }),
      },
    ),

  removeDocumentPermission: (workspaceId: string, documentId: string, targetUserId: string) =>
    apiRequest<{ ok: boolean }>(
      `/api/v1/workspaces/${workspaceId}/documents/${documentId}/permissions/${targetUserId}`,
      { method: 'DELETE' },
    ),

  listVersions: (workspaceId: string, documentId: string) =>
    apiRequest<{ versions: DocumentVersion[] }>(`/api/v1/workspaces/${workspaceId}/documents/${documentId}/versions`, {
      method: 'GET',
    }),

  getVersion: (workspaceId: string, documentId: string, versionNumber: number) =>
    apiRequest<{ version: DocumentVersion }>(
      `/api/v1/workspaces/${workspaceId}/documents/${documentId}/versions/${versionNumber}`,
      { method: 'GET' },
    ),

  createVersion: (workspaceId: string, documentId: string) =>
    versionRequest<{ version: DocumentVersion }>(`/api/v1/workspaces/${workspaceId}/documents/${documentId}/versions`),

  restoreVersion: (workspaceId: string, documentId: string, versionNumber: number) =>
    versionRequest<{ document: Document; newVersion: DocumentVersion }>(
      `/api/v1/workspaces/${workspaceId}/documents/${documentId}/versions/${versionNumber}/restore`,
    ),

  requestWsTicket: (workspaceId: string, documentId: string) =>
    apiRequest<{ ticket: string }>('/api/v1/ws/ticket', {
      method: 'POST',
      body: JSON.stringify({ workspaceId, documentId }),
    }),
};
