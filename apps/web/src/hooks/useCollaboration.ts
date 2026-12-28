'use client';

import { useState, useEffect } from 'react';
import * as Y from 'yjs';
import { api, ApiError } from '@/lib/api';
import { activeAccount, authorizeRead, cacheConfirmed, invalidate, onInvalidate, readConfirmed } from '@/lib/read-cache';
import { CollabProvider, CollabProviderStatus, PersistenceState } from '@/lib/collab-provider';
import { getCollaboratorColor } from '@/lib/collab-colors';

export interface UseCollaborationOptions {
  workspaceId: string;
  documentId: string;
  enabled: boolean;
  user?: {
    id: string;
    displayName: string;
    color?: string;
  };
}

export interface CollabUser {
  id: string;
  name: string;
  color: string;
  isCurrentUser: boolean;
  clientId: number;
}

export interface UseCollaborationReturn {
  provider: CollabProvider | null;
  yDoc: Y.Doc | null;
  status: CollabProviderStatus;
  persistenceState: PersistenceState;
  error: Error | null;
  connectedUsers: CollabUser[];
  editable: boolean;
  flushPersistence: () => void;
}

export function useCollaboration({
  workspaceId,
  documentId,
  enabled,
  user,
}: UseCollaborationOptions): UseCollaborationReturn {
  const [provider, setProvider] = useState<CollabProvider | null>(null);
  const [yDoc, setYDoc] = useState<Y.Doc | null>(null);
  const [status, setStatus] = useState<CollabProviderStatus>('disconnected');
  const [persistenceState, setPersistenceState] = useState<PersistenceState>('persisted');
  const [error, setError] = useState<Error | null>(null);
  const [connectedUsers, setConnectedUsers] = useState<CollabUser[]>([]);
  const [editable, setEditable] = useState(false);

  useEffect(() => {
    if (!enabled || !workspaceId || !documentId || !user || activeAccount() !== user.id) {
      setProvider(null);
      setYDoc(null);
      setStatus('disconnected');
      setPersistenceState('persisted');
      setError(null);
      setConnectedUsers([]);
      setEditable(false);
      return;
    }

    let isMounted = true;
    const doc = new Y.Doc();
    const scope = { account: user.id, workspace: workspaceId, document: documentId };
    let view: Y.Doc | undefined;
    let generation = 0;
    let awareness: CollabProvider['awareness'] | undefined;
    let authorizedAt = Date.now();
    let hydrated = false;
    function clearView() {
      generation++;
      view?.destroy();
      view = undefined;
      setEditable(false);
      setYDoc(null);
      setConnectedUsers([]);
    }
    async function showOffline() {
      clearView();
      const version = generation;
      const cached = await readConfirmed(scope);
      if (!isMounted || generation !== version) return cached?.destroy();
      view = cached;
      setYDoc(cached ?? null);
    }
    const userColor = user?.color || getCollaboratorColor(user?.id);
    const userInfo = user
      ? { id: user.id, displayName: user.displayName, color: userColor }
      : undefined;

    const colProvider = new CollabProvider({
      workspaceId,
      documentId,
      doc,
      user: userInfo,
      onStatusChange: (newStatus) => {
        if (isMounted) {
          setStatus(newStatus);
          if (newStatus === 'disconnected') void showOffline();
          if (newStatus === 'error') clearView();
        }
      },
      onView: (live, canEdit) => {
        if (!isMounted || activeAccount() !== scope.account) return;
        generation++;
        view?.destroy();
        view = undefined;
        if (!canEdit) {
          authorizeRead(scope, authorizedAt);
          if (hydrated) window.dispatchEvent(new Event('document:rehydrated'));
          hydrated = true;
        }
        setYDoc(live);
        setEditable(canEdit);
        setError(null);
        if (awareness !== colProvider.awareness) {
          awareness?.off('change', updateConnectedUsers);
          awareness = colProvider.awareness;
          awareness.on('change', updateConnectedUsers);
        }
        updateConnectedUsers();
      },
      onAuthorized: at => { authorizedAt = at; },
      onConfirmed: bytes => { if (isMounted) cacheConfirmed(scope, bytes); },
      onPersistenceChange: (newPersistenceState) => {
        if (isMounted) {
          setPersistenceState(newPersistenceState);
        }
      },
      onError: (err) => {
        if (isMounted) {
          setError(err);
          if (err instanceof ApiError && [401,403,404].includes(err.status)) {
            invalidate(scope);
            if (err.status === 403) void api.getWorkspace(workspaceId).catch(() => undefined);
          }
        }
      },
    });

    const updateConnectedUsers = () => {
      if (!isMounted) return;
      const states = colProvider.awareness.getStates();
      const usersList: CollabUser[] = [];

      states.forEach((state, clientID) => {
        const u = state.user as { id?: string; name?: string; color?: string } | undefined;
        if (u && (u.name || u.id)) {
          const userId = u.id || `client-${clientID}`;
          const isCurrentUser = clientID === colProvider.doc.clientID || (user?.id ? u.id === user.id : false);
          const assignedColor = u.color || getCollaboratorColor(userId);

          usersList.push({
            id: userId,
            name: u.name || 'Collaborator',
            color: assignedColor,
            isCurrentUser,
            clientId: clientID,
          });
        }
      });

      setConnectedUsers(usersList);
    };

    setProvider(colProvider);
    void showOffline();
    const unsubscribe = onInvalidate(change => {
      if (scope.account !== change.account || (change.workspace && workspaceId !== change.workspace) ||
          (change.document && change.document !== documentId)) return;
      isMounted = false;
      clearView();
      colProvider.destroy();
      setStatus('error');
    });
    const offline = () => colProvider.disconnect();
    const online = () => { if (isMounted) void colProvider.connect(); };
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    return () => {
      isMounted = false;
      unsubscribe();
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      awareness?.off('change', updateConnectedUsers);
      colProvider.destroy();
      view?.destroy();
      doc.destroy();
      setProvider(null);
      setYDoc(null);
      setStatus('disconnected');
      setPersistenceState('persisted');
      setError(null);
      setConnectedUsers([]);
      setEditable(false);
    };
  }, [workspaceId, documentId, enabled, user?.id, user?.displayName, user?.color]);

  const flushPersistence = () => {
    provider?.requestPersistenceFlush();
  };

  return {
    provider,
    yDoc,
    status,
    persistenceState,
    error,
    connectedUsers,
    editable,
    flushPersistence,
  };
}
