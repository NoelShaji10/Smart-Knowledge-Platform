'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { EditorContent } from '@tiptap/react';
import { Document, api, ApiError } from '@/lib/api';
import { EditorToolbar } from './EditorToolbar';
import { EditorStatusBar } from './EditorStatusBar';
import { useToast } from '@/components/ui';
import { useEditorSetup } from '@/hooks/useEditorSetup';
import type { SaveState } from '@/hooks/useEditorAutosave';
import { useCollaboration, CollabUser } from '@/hooks/useCollaboration';
import { useAuth } from '@/contexts/AuthContext';
import { getCollaboratorColor } from '@/lib/collab-colors';
import { EditorProvider, EditorMode, EditorContextType } from '@/contexts/EditorContext';
import { KeyboardShortcutsExtension } from './extensions/KeyboardShortcuts';
import { ConnectionStatusBanner } from './ConnectionStatusBanner';
import styles from './DocumentEditor.module.css';

export type { SaveState };

export interface DocumentEditorProps {
  workspaceId: string;
  document: Document;
  readOnly?: boolean;
  collaborative?: boolean;
  onSaveStateChange?: (state: SaveState) => void;
  onDocumentUpdated?: (doc: Document) => void;
  onLiveChange?: (state: { documentId: string; connected: boolean; editing: boolean }) => void;
  onConnectedUsersChange?: (users: CollabUser[]) => void;
}

export function DocumentEditor({
  workspaceId,
  document,
  readOnly = false,
  collaborative,
  onSaveStateChange,
  onDocumentUpdated,
  onConnectedUsersChange,
  onLiveChange,
}: DocumentEditorProps) {
  const isCollaborative = collaborative ?? (!readOnly && !document.is_archived);
  const { user: authUser } = useAuth();
  const { showToast } = useToast();

  const [title, setTitle] = useState(document.title || 'Untitled Document');
  const [isFocusMode, setIsFocusMode] = useState(false);
  const [collabTitleSaveState, setCollabTitleSaveState] = useState<SaveState>('saved');

  const lastDocIdRef = useRef<string>(document.id);
  const lastSnapshotVersionRef = useRef<number | null | undefined>(document.snapshot_version);
  const titleDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const inFlightTitlePromiseRef = useRef<Promise<void> | null>(null);
  const pendingTitleToSaveRef = useRef<string | null>(null);

  const toggleFocusMode = useCallback(() => {
    setIsFocusMode((prev) => !prev);
  }, []);

  const currentUser = useMemo(() => {
    if (!authUser) return undefined;
    const name = authUser.displayName || authUser.email?.split('@')[0] || 'User';
    return {
      id: authUser.id,
      displayName: name,
      color: getCollaboratorColor(authUser.id),
    };
  }, [authUser]);

  // 1. Collaboration Hook Lifecycle
  const {
    provider,
    yDoc,
    status: collabStatus,
    editable,
    persistenceState: collabPersistenceState,
    connectedUsers,
    flushPersistence,
  } = useCollaboration({
    workspaceId,
    documentId: document.id,
    enabled: isCollaborative,
    user: currentUser,
  });

  useEffect(() => {
    if (onConnectedUsersChange) {
      onConnectedUsersChange(connectedUsers);
    }
  }, [connectedUsers, onConnectedUsersChange]);

  const isEditable = !readOnly && isCollaborative && collabStatus === 'connected' && editable;
  useEffect(() => {
    onLiveChange?.({ documentId: document.id, connected: collabStatus === 'connected', editing: isEditable });
  }, [document.id, isEditable, collabStatus, onLiveChange]);
  const authority = useRef(0);
  const titleInterrupted = useRef(false);
  useEffect(() => {
    authority.current++;
    if (!isEditable) {
      if (titleDebounceTimerRef.current || inFlightTitlePromiseRef.current) {
        titleInterrupted.current = true;
        setCollabTitleSaveState('error');
      }
      setTitle(document.title || 'Untitled Document');
      pendingTitleToSaveRef.current = null;
      inFlightTitlePromiseRef.current = null;
      if (titleDebounceTimerRef.current) clearTimeout(titleDebounceTimerRef.current);
      titleDebounceTimerRef.current = null;
    }
    return () => { authority.current++; };
  }, [document.id, isEditable, provider]);

  const executeTitleSave = useCallback(
    async (titleToSend: string): Promise<void> => {
      if (!isEditable || !provider?.canEdit) return;
      const epoch = authority.current;
      setCollabTitleSaveState('saving');
      const docIdAtStart = document.id;

      const savePromise = (async () => {
        try {
          const res = await api.updateDocument(workspaceId, docIdAtStart, { title: titleToSend });

          // Document switch safety guard
          if (epoch !== authority.current || !provider.canEdit || lastDocIdRef.current !== docIdAtStart) {
            return;
          }

          const nextPending = pendingTitleToSaveRef.current;
          pendingTitleToSaveRef.current = null;

          if (nextPending !== null && nextPending !== titleToSend) {
            await executeTitleSave(nextPending);
          } else if (!titleDebounceTimerRef.current) {
            titleInterrupted.current = false;
            setCollabTitleSaveState('saved');
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('document:updated', { detail: { document: res.document } }),
              );
            }
            if (onDocumentUpdated) {
              onDocumentUpdated(res.document);
            }
          }
        } catch (err) {
          // Document switch safety guard
          if (epoch !== authority.current || !provider.canEdit || lastDocIdRef.current !== docIdAtStart) {
            return;
          }

          pendingTitleToSaveRef.current = null;
          setCollabTitleSaveState('error');
          if (err instanceof ApiError && err.status === 403) {
            showToast('Access denied: You do not have permission to edit this document title', 'error');
          } else {
            showToast('Failed to save document title', 'error');
          }
        } finally {
          if (epoch === authority.current) inFlightTitlePromiseRef.current = null;
        }
      })();

      inFlightTitlePromiseRef.current = savePromise;
      return savePromise;
    },
    [workspaceId, document.id, onDocumentUpdated, showToast, isEditable, provider],
  );

  const queueCollabTitleSave = useCallback(
    (targetTitle: string) => {
      setCollabTitleSaveState('saving');
      if (inFlightTitlePromiseRef.current !== null) {
        pendingTitleToSaveRef.current = targetTitle;
      } else {
        executeTitleSave(targetTitle);
      }
    },
    [executeTitleSave],
  );

  const triggerCollabTitleSave = useCallback(
    (newTitle: string) => {
      setCollabTitleSaveState('saving');
      if (titleDebounceTimerRef.current) {
        clearTimeout(titleDebounceTimerRef.current);
      }

      titleDebounceTimerRef.current = setTimeout(() => {
        titleDebounceTimerRef.current = null;
        queueCollabTitleSave(newTitle);
      }, 500);
    },
    [queueCollabTitleSave],
  );

  useEffect(() => {
    return () => {
      if (titleDebounceTimerRef.current) {
        clearTimeout(titleDebounceTimerRef.current);
      }
    };
  }, []);

  const handleToggleLinkPopover = useCallback(() => {
    if (!isEditable || !provider?.canEdit) return;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('editor:toggle-link-popover'));
    }
  }, [isEditable, provider]);

  const handleManualSave = useCallback(() => {
    if (!isEditable || !provider?.canEdit) return;
    if (titleDebounceTimerRef.current || (collabTitleSaveState === 'error' && !titleInterrupted.current)) {
      if (titleDebounceTimerRef.current) clearTimeout(titleDebounceTimerRef.current);
      titleDebounceTimerRef.current = null;
      queueCollabTitleSave(title);
    }
    flushPersistence();
  }, [isEditable, provider, title, collabTitleSaveState, queueCollabTitleSave, flushPersistence]);

  const shortcutsExtension = useMemo(() => {
    return KeyboardShortcutsExtension.configure({
      onSave: handleManualSave,
      onToggleLinkPopover: handleToggleLinkPopover,
      onToggleFocusMode: toggleFocusMode,
    });
  }, [handleManualSave, handleToggleLinkPopover, toggleFocusMode]);

  // 2. Editor Setup with yDoc and provider for collaborative mode
  const { editor } = useEditorSetup({
    content: isCollaborative ? '<p></p>' : document.content_text || '<p></p>',
    editable: isEditable,
    extensions: [shortcutsExtension],
    yDoc: isCollaborative ? yDoc : null,
    provider: isCollaborative && collabStatus === 'connected' ? provider : null,
    user: currentUser ? { name: currentUser.displayName, color: currentUser.color } : undefined,
  });

  // Dynamically set editor editable state when connection status or readOnly state changes
  useEffect(() => {
    if (editor && !editor.isDestroyed) {
      editor.setEditable(isEditable);
    }
  }, [editor, isEditable]);

  // Escape key handler for focus mode
  useEffect(() => {
    if (!isFocusMode) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setIsFocusMode(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFocusMode]);

  // Global shortcut handler for Save (Ctrl+S / Cmd+S)
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        handleManualSave();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleManualSave]);

  // 3. Document prop synchronization
  useEffect(() => {
    const isDocumentSwitch = document.id !== lastDocIdRef.current;
    const isVersionRestored = document.snapshot_version !== lastSnapshotVersionRef.current;

    if (isDocumentSwitch || isVersionRestored) {
      lastDocIdRef.current = document.id;
      lastSnapshotVersionRef.current = document.snapshot_version;
      if (titleDebounceTimerRef.current) {
        clearTimeout(titleDebounceTimerRef.current);
        titleDebounceTimerRef.current = null;
      }
      pendingTitleToSaveRef.current = null;
      inFlightTitlePromiseRef.current = null;
      setCollabTitleSaveState('saved');
      if (isDocumentSwitch) {
        titleInterrupted.current = false;
        setIsFocusMode(false);
      }
      setTitle(document.title || 'Untitled Document');

      if (!isCollaborative && editor) {
        editor.commands.setContent(document.content_text || '<p></p>');
      }
    } else {
      if (!isCollaborative) {
        setTitle(document.title || 'Untitled Document');
        if (editor && editor.getHTML() !== document.content_text) {
          editor.commands.setContent(document.content_text || '<p></p>');
        }
      } else {
        if (collabTitleSaveState === 'saved' && pendingTitleToSaveRef.current === null && inFlightTitlePromiseRef.current === null) {
          setTitle(document.title || 'Untitled Document');
        }
      }
    }
  }, [
    document.id,
    document.snapshot_version,
    document.title,
    document.content_text,
    editor,
    isCollaborative,
    collabTitleSaveState,
  ]);

  const hasCollabUnsavedChanges =
    collabPersistenceState === 'editing' ||
    collabPersistenceState === 'saving' ||
    collabPersistenceState === 'delayed' ||
    collabPersistenceState === 'error' ||
    provider?.interrupted ||
    collabTitleSaveState === 'error' ||
    collabTitleSaveState === 'saving' ||
    pendingTitleToSaveRef.current !== null ||
    inFlightTitlePromiseRef.current !== null;

  const effectiveHasUnsavedChanges = isCollaborative && hasCollabUnsavedChanges;

  // Unsaved changes unload guard
  useEffect(() => {
    function handleBeforeUnload(e: BeforeUnloadEvent) {
      if (effectiveHasUnsavedChanges) {
        e.preventDefault();
        e.returnValue = '';
      }
    }
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [effectiveHasUnsavedChanges]);

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!isEditable || !provider?.canEdit) return;
    const val = e.target.value;
    setTitle(val);
    triggerCollabTitleSave(val);
  };

  const effectiveSaveState: SaveState = useMemo(() => {
    if (readOnly) {
      return 'readonly';
    }

    if (!isCollaborative) return 'readonly';
    if (provider?.interrupted || titleInterrupted.current) return 'error';
    if (collabStatus === 'connected' && !editable) return 'readonly';

    // 1. Check title save state first
    if (collabTitleSaveState === 'error') {
      return 'error';
    }
    if (
      collabTitleSaveState === 'saving' ||
      pendingTitleToSaveRef.current !== null ||
      inFlightTitlePromiseRef.current !== null
    ) {
      return 'saving';
    }

    // 2. Check connection status
    if (collabStatus === 'connecting') {
      return 'recovering';
    }
    if (collabStatus === 'error') {
      return 'error';
    }
    if (collabStatus === 'disconnected') {
      return 'disconnected';
    }

    // 3. Collab status is 'connected' — use real server persistence state
    if (collabPersistenceState === 'error') {
      return 'error';
    }
    if (collabPersistenceState === 'saving') {
      return 'saving';
    }
    if (collabPersistenceState === 'editing') {
      return 'editing';
    }
    if (collabPersistenceState === 'delayed') {
      return 'delayed';
    }

    return 'saved';
  }, [
    readOnly,
    isCollaborative,
    editable, provider, provider?.interrupted,
    collabTitleSaveState,
    collabStatus,
    collabPersistenceState,
  ]);

  useEffect(() => {
    if (onSaveStateChange) {
      onSaveStateChange(effectiveSaveState);
    }
  }, [effectiveSaveState, onSaveStateChange]);

  const editorMode: EditorMode = isCollaborative
    ? 'collaborative'
    : 'readonly';

  const contextValue: EditorContextType = {
    editor,
    readOnly: !isEditable,
    saveState: effectiveSaveState,
    hasUnsavedChanges: effectiveHasUnsavedChanges,
    editorMode,
    isFocusMode,
    toggleFocusMode,
    triggerSave: handleManualSave,
    collabStatus,
    connectedUsers: isCollaborative ? connectedUsers : [],
  };

  return (
    <EditorProvider value={contextValue}>
      <div className={`${styles.editorWrapper} ${isFocusMode ? styles.focusMode : ''}`}>
        {isFocusMode && (
          <div className={styles.focusBadge} role="status">
            <span>⛶ Focus Mode</span>
          </div>
        )}

        {isCollaborative && (
          <ConnectionStatusBanner
            status={collabStatus}
            readOnly={!isEditable}
            onRetry={() => {
              if (provider) {
                provider.connect();
              }
            }}
          />
        )}

        {(provider?.interrupted || titleInterrupted.current) && (
          <p role="alert">Some changes were not confirmed before disconnect. Check the server copy before continuing.</p>
        )}
        {isEditable && !titleInterrupted.current && collabTitleSaveState === 'error' && (
          <p role="alert">The title was not confirmed.{' '}
            <button type="button" aria-label="Retry title save" onClick={handleManualSave}>Retry title save</button>
          </p>
        )}
        {/* Document Meta Ribbon */}
        <div className={styles.metaRibbon} aria-label="Document metadata">
          <div className={styles.metaLeft}>
            <span className={styles.docTypeBadge}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
              <span>{document.is_archived ? 'Archived Document' : 'Document'}</span>
            </span>
            <span className={styles.metaDot} aria-hidden="true">•</span>
            <span className={styles.metaTime}>
              Updated {new Date(document.updated_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
            </span>
          </div>
          <div className={styles.metaRight}>
            <span className={styles.modeIndicator}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
              <span>{isEditable ? 'Live Edit Mode' : 'View Only'}</span>
            </span>
          </div>
        </div>

        <input
          type="text"
          value={title}
          onChange={handleTitleChange}
          disabled={!isEditable}
          placeholder="Untitled Document"
          className={styles.titleInput}
          aria-label="Document Title"
        />

        <EditorToolbar
          editor={editor}
          disabled={!isEditable}
          readOnly={!isEditable}
          isFocusMode={isFocusMode}
          onToggleFocusMode={toggleFocusMode}
        />

        <div className={styles.editorArea} role="region" aria-label="Document content editor">
          <EditorContent editor={editor} />
        </div>

        <EditorStatusBar
          editor={editor}
          collabStatus={isCollaborative ? collabStatus : undefined}
          connectedUsers={isCollaborative ? connectedUsers : []}
          readOnly={!isEditable}
          saveState={effectiveSaveState}
        />
      </div>
    </EditorProvider>
  );
}
