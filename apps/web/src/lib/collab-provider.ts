import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { api, ApiError, registerEditSession } from './api';

export const MESSAGE_YJS_SYNC = 0;
export const MESSAGE_YJS_AWARENESS = 1;
export const MESSAGE_PERSISTENCE = 2;

export const PERSISTENCE_STATUS_PERSISTED = 0;
export const PERSISTENCE_STATUS_PERSISTING = 1;
export const PERSISTENCE_STATUS_ERROR = 2;

export type CollabProviderStatus = 'connecting' | 'connected' | 'disconnected' | 'error';
export type PersistenceState = 'persisted' | 'editing' | 'saving' | 'error' | 'delayed';

export interface CollabProviderOptions {
  workspaceId: string;
  documentId: string;
  doc: Y.Doc;
  collabUrl?: string;
  user?: {
    id: string;
    displayName: string;
    color?: string;
  };
  onAuthorized?: (at: number) => void;
  onView?: (doc: Y.Doc, editable: boolean) => void;
  onConfirmed?: (bytes: Uint8Array) => void;
  onStatusChange?: (status: CollabProviderStatus) => void;
  onPersistenceChange?: (state: PersistenceState, details?: { error?: string }) => void;
  onError?: (error: Error) => void;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
}

export class CollabProvider {
  public readonly workspaceId: string;
  public readonly documentId: string;
  public doc: Y.Doc;
  public awareness: awarenessProtocol.Awareness;
  public status: CollabProviderStatus = 'disconnected';
  public persistenceState: PersistenceState = 'persisted';

  private opened = false;
  private attempt = 0;
  private unconfirmed = false;
  public get canEdit() {
    return !this.isDestroyed && this.status === 'connected' && !!this.releaseEditSession && this.ws?.readyState === WebSocket.OPEN;
  }
  public get interrupted() { return this.unconfirmed; }

  private collabUrl: string;
  private ws: WebSocket | null = null;
  private releaseEditSession?: () => void;
  private isDestroyed = false;
  private onStatusChange?: (status: CollabProviderStatus) => void;
  private onPersistenceChange?: (state: PersistenceState, details?: { error?: string }) => void;
  private onError?: (error: Error) => void;

  private localEditRev = 0;
  private acknowledgedLocalRev = 0;
  private pendingSaves = new Set<number>();
  private committedGeneration = 0;
  private proofAttempt = 0;

  private async confirmBytes(ws: WebSocket, digest: Uint8Array) {
    if (!this.options.onConfirmed || digest.length !== 32 || !globalThis.crypto?.subtle) return;
    const attempt = ++this.proofAttempt;
    const bytes = Y.encodeStateAsUpdate(this.doc).slice();
    const actual = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (this.ws !== ws || this.isDestroyed || this.status !== 'connected' ||
        attempt !== this.proofAttempt || this.isDirty) return;
    if (actual.every((value, i) => value === digest[i])) this.options.onConfirmed(bytes);
  }
  private latestPersistedSeq = 0;
  private latestErrorSeq = 0;

  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private currentBackoffMs: number;
  private initialBackoffMs: number;
  private maxBackoffMs: number;

  constructor(private readonly options: CollabProviderOptions) {
    this.workspaceId = options.workspaceId;
    this.documentId = options.documentId;
    this.doc = options.doc;
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.collabUrl = options.collabUrl || process.env.NEXT_PUBLIC_COLLAB_URL || 'http://localhost:3001';
    this.onStatusChange = options.onStatusChange;
    this.onPersistenceChange = options.onPersistenceChange;
    this.onError = options.onError;

    this.initialBackoffMs = options.initialBackoffMs ?? 1000;
    this.currentBackoffMs = this.initialBackoffMs;
    this.maxBackoffMs = options.maxBackoffMs ?? 30000;

    this.doc.on('update', this.handleDocUpdate);
    this.awareness.on('update', this.handleAwarenessUpdate);

    if (options.user) {
      this.setUser(options.user);
    }

    this.connect();
  }

  public setUser(user: { id: string; displayName: string; color?: string }): void {
    this.awareness.setLocalStateField('user', {
      id: user.id,
      name: user.displayName,
      color: user.color,
    });
  }

  private updateStatus(newStatus: CollabProviderStatus): void {
    if (this.status !== newStatus) {
      this.status = newStatus;
      if (this.onStatusChange && !this.isDestroyed) {
        this.onStatusChange(newStatus);
      }
    }
  }

  private updatePersistenceState(newState: PersistenceState, details?: { error?: string }): void {
    if (this.persistenceState !== newState) {
      this.persistenceState = newState;
      if (this.onPersistenceChange && !this.isDestroyed) {
        this.onPersistenceChange(newState, details);
      }
    }
  }

  public get isDirty(): boolean {
    return this.localEditRev > this.acknowledgedLocalRev;
  }

  public getLocalEditRev(): number {
    return this.localEditRev;
  }

  public getAcknowledgedLocalRev(): number {
    return this.acknowledgedLocalRev;
  }

  public getLatestPersistedSeq(): number {
    return this.latestPersistedSeq;
  }

  public requestPersistenceFlush(): void {
    if (this.canEdit && this.ws) {
      try {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_PERSISTENCE);
        this.ws.send(encoding.toUint8Array(encoder));
      } catch {
        console.error('[CollabProvider] Failed to send persistence flush request');
      }
    }
  }

  private handleDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin !== this) {
      this.localEditRev += 1;
      this.updatePersistenceState('editing');
    }
    if (origin !== this && this.canEdit && this.ws) {
      try {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_YJS_SYNC);
        syncProtocol.writeUpdate(encoder, update);
        encoding.writeVarUint(encoder, this.localEditRev);
        this.ws.send(encoding.toUint8Array(encoder));
      } catch {
        console.error('[CollabProvider] Failed to send document update over WebSocket');
      }
    }
  };

  private handleAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    if (origin !== 'remote' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        const changedClients = added.concat(updated).concat(removed);
        const awarenessUpdate = awarenessProtocol.encodeAwarenessUpdate(this.awareness, changedClients);
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_YJS_AWARENESS);
        encoding.writeVarUint8Array(encoder, awarenessUpdate);
        this.ws.send(encoding.toUint8Array(encoder));
      } catch {
        console.error('[CollabProvider] Failed to send awareness update over WebSocket');
      }
    }
  };

  private scheduledReconnects = 0;
  get reconnectCount() { return this.scheduledReconnects; }

  private scheduleReconnect(): void {
    if (this.isDestroyed || this.reconnectTimeout) return;

    this.scheduledReconnects++;
    // Calculate delay with ±20% jitter
    const jitterFactor = 0.8 + Math.random() * 0.4;
    const delay = Math.min(this.maxBackoffMs, Math.round(this.currentBackoffMs * jitterFactor));

    // Increase backoff exponentially for next attempt
    this.currentBackoffMs = Math.min(this.maxBackoffMs, this.currentBackoffMs * 2);

    this.updateStatus('connecting');

    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      if (!this.isDestroyed) {
        this.connect();
      }
    }, delay);
  }

  private closed(socket: WebSocket) {
    if (this.ws !== socket) return;
    this.releaseEditSession?.();
    this.releaseEditSession = undefined;
    this.unconfirmed ||= this.isDirty;
    this.ws = null;
    if (!this.isDestroyed) {
      this.updateStatus('disconnected');
      this.scheduleReconnect();
    }
  }

  public disconnect() {
    this.attempt++;
    const socket = this.ws;
    if (socket) {
      socket.close();
      this.closed(socket);
    } else if (!this.isDestroyed) this.scheduleReconnect();
  }

  public async connect(): Promise<void> {
    if (
      this.isDestroyed ||
      (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING))
    ) {
      return;
    }

    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    this.pendingSaves.clear();
    this.committedGeneration = 0;
    this.latestPersistedSeq = 0;
    this.updateStatus('connecting');

    const attempt = ++this.attempt;
    try {
      // 1. Acquire fresh opaque single-use ticket via API
      const requested = Date.now();
      const { ticket } = await api.requestWsTicket(this.workspaceId, this.documentId);

      if (this.isDestroyed || attempt !== this.attempt) return;
      this.options.onAuthorized?.(requested);
      if (this.opened || this.doc.store.clients.size) {
        this.doc.off('update', this.handleDocUpdate);
        this.awareness.off('update', this.handleAwarenessUpdate);
        this.awareness.destroy();
        if (this.doc !== this.options.doc) this.doc.destroy();
        this.doc = new Y.Doc();
        this.awareness = new awarenessProtocol.Awareness(this.doc);
        this.doc.on('update', this.handleDocUpdate);
        this.awareness.on('update', this.handleAwarenessUpdate);
        if (this.options.user) this.setUser(this.options.user);
        this.localEditRev = this.acknowledgedLocalRev = 0;
      }
      this.opened = true;

      // 2. Format WebSocket URL correctly using scheme substitution
      let wsBase = this.collabUrl;
      if (wsBase.startsWith('http://')) {
        wsBase = wsBase.replace('http://', 'ws://');
      } else if (wsBase.startsWith('https://')) {
        wsBase = wsBase.replace('https://', 'wss://');
      } else if (!wsBase.startsWith('ws://') && !wsBase.startsWith('wss://')) {
        const isSecure = typeof window !== 'undefined' && window.location.protocol === 'https:';
        wsBase = `${isSecure ? 'wss' : 'ws'}://${wsBase}`;
      }

      // Remove trailing slash if present
      wsBase = wsBase.replace(/\/$/, '');
      const wsUrl = `${wsBase}/ws/doc/${encodeURIComponent(this.documentId)}?ticket=${encodeURIComponent(ticket)}&persistence=1`;

      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        if (this.isDestroyed || this.ws !== ws) {
          ws.close();
          return;
        }

        // Reset exponential backoff on successful connection
        this.currentBackoffMs = this.initialBackoffMs;
        if (!this.isDirty) this.updatePersistenceState('delayed');


        // Send initial SyncStep1 to server
        const encoderSync = encoding.createEncoder();
        encoding.writeVarUint(encoderSync, MESSAGE_YJS_SYNC);
        // Always ask for the entire authoritative document.
        encoding.writeVarUint(encoderSync, syncProtocol.messageYjsSyncStep1);
        encoding.writeVarUint8Array(encoderSync, Uint8Array.of(0));
        ws.send(encoding.toUint8Array(encoderSync));

        // Send initial local awareness state to server
        if (this.awareness.getLocalState() !== null) {
          const awarenessUpdate = awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]);
          const encoderAwareness = encoding.createEncoder();
          encoding.writeVarUint(encoderAwareness, MESSAGE_YJS_AWARENESS);
          encoding.writeVarUint8Array(encoderAwareness, awarenessUpdate);
          ws.send(encoding.toUint8Array(encoderAwareness));
        }
      };

      ws.onmessage = (event: MessageEvent) => {
        if (this.isDestroyed || this.ws !== ws) return;

        let buf: Uint8Array;
        if (event.data instanceof ArrayBuffer) {
          buf = new Uint8Array(event.data);
        } else if (ArrayBuffer.isView(event.data)) {
          buf = new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength);
        } else {
          return;
        }

        if (buf.length === 0) return;

        try {
          const decoder = decoding.createDecoder(buf);
          const messageType = decoding.readVarUint(decoder);

          if (messageType === MESSAGE_YJS_SYNC) {
            const encoder = encoding.createEncoder();
            encoding.writeVarUint(encoder, MESSAGE_YJS_SYNC);

            const step = decoding.readVarUint(decoder);
            if (step === syncProtocol.messageYjsSyncStep1) {
              // Never answer with cached or disconnected client state.
              encoding.writeVarUint(encoder, syncProtocol.messageYjsSyncStep2);
              encoding.writeVarUint8Array(encoder, Uint8Array.of(0, 0));
              encoding.writeVarUint(encoder, 0);
              ws.send(encoding.toUint8Array(encoder));
            } else if (step === syncProtocol.messageYjsSyncStep2 || step === syncProtocol.messageYjsUpdate) {
              const bytes = decoding.readVarUint8Array(decoder);
              Y.applyUpdate(this.doc, bytes, this);
              if (step === syncProtocol.messageYjsSyncStep2 && this.status !== 'connected') {
                this.updateStatus('connected');
                this.options.onView?.(this.doc, false);
              }
            }
          } else if (messageType === 3) {
            const handle = decoding.readVarString(decoder);
            if (this.status === 'connected' && ws.readyState === WebSocket.OPEN && /^[a-f0-9]{64}$/.test(handle)) {
              this.releaseEditSession?.();
              this.releaseEditSession = registerEditSession(this.workspaceId, this.documentId, handle);
              this.options.onView?.(this.doc, true);
            }
          } else if (messageType === MESSAGE_YJS_AWARENESS) {
            const awarenessUpdate = decoding.readVarUint8Array(decoder);
            awarenessProtocol.applyAwarenessUpdate(this.awareness, awarenessUpdate, 'remote');
          } else if (messageType === MESSAGE_PERSISTENCE) {
            const status = decoding.readVarUint(decoder);
            const seq = decoding.readVarUint(decoder);

            if (status === PERSISTENCE_STATUS_PERSISTING) {
              if (seq < this.latestPersistedSeq) return;
              this.pendingSaves.add(seq);
              this.updatePersistenceState('saving');
            } else if (status === PERSISTENCE_STATUS_PERSISTED) {
              if (seq < this.latestPersistedSeq) return;
              let digest: Uint8Array | undefined;
              // Older servers can report room status but cannot prove local update inclusion.
              if (decoding.hasContent(decoder)) {
                const revision = decoding.readVarUint(decoder);
                const generation = decoding.readVarUint(decoder);
                if (generation < this.committedGeneration || revision > this.localEditRev) return;
                if (decoding.hasContent(decoder)) digest = decoding.readVarUint8Array(decoder);
                if (generation > this.committedGeneration) this.proofAttempt++;
                this.committedGeneration = generation;
                if (generation > 0) this.acknowledgedLocalRev = Math.max(this.acknowledgedLocalRev, revision);
              }
              this.latestPersistedSeq = seq;
              this.pendingSaves.forEach(pending => {
                if (pending <= seq) this.pendingSaves.delete(pending);
              });
              if (!this.isDirty && this.status === 'connected') {
                if (this.acknowledgedLocalRev > 0) this.unconfirmed = false;
                if (digest) void this.confirmBytes(ws, digest).catch(() => { /* retain previous proof */ });
              }
              this.updatePersistenceState(this.isDirty ? 'editing' : this.unconfirmed ? 'error' : 'persisted');
            } else if (status === PERSISTENCE_STATUS_ERROR) {
              let errorMsg = 'Failed to persist document snapshot';
              try {
                if (decoding.hasContent(decoder)) {
                  errorMsg = decoding.readVarString(decoder);
                }
              } catch {
                // Ignore decoding error
              }

              this.pendingSaves.delete(seq);

              // Stale error guard: an old failure must NOT overwrite a newer successful persistence state
              // or overwrite an in-flight persistence operation for a newer revision.
              const hasNewerPersisted = seq < this.latestPersistedSeq;
              let hasNewerInFlight = false;
              this.pendingSaves.forEach(s => {
                if (s > seq) {
                  hasNewerInFlight = true;
                }
              });

              if (!hasNewerPersisted && !hasNewerInFlight) {
                this.latestErrorSeq = Math.max(this.latestErrorSeq, seq);
                this.updatePersistenceState('error', { error: errorMsg });
              }
            }
          }
        } catch {
          console.error('[CollabProvider] Error processing incoming message');
        }
      };

      ws.onerror = () => {
        if (this.isDestroyed || this.ws !== ws) return;
        const err = new Error('WebSocket connection error');
        if (this.onError) {
          this.onError(err);
        }
      };

      ws.onclose = () => this.closed(ws);
    } catch (err) {
      if (this.isDestroyed || this.attempt !== attempt) return;
      const error = err instanceof Error ? err : new Error(String(err));

      if (this.onError) {
        this.onError(error);
      }

      // Check if ticket request failed due to non-retryable authorization/authentication errors
      const isAuthError =
        err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404);

      if (isAuthError) {
        // Stop retrying on deterministic auth failures (e.g. ticket denied, user unauthenticated, permission revoked)
        this.updateStatus('error');
      } else {
        // Temporary network or server error — schedule reconnect retry
        this.scheduleReconnect();
      }
    }
  }

  public destroy(): void {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    this.releaseEditSession?.();

    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    this.doc.off('update', this.handleDocUpdate);
    this.awareness.off('update', this.handleAwarenessUpdate);

    try {
      awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'local');
      this.awareness.destroy();
    } catch {
      // Ignore awareness destruction errors
    }

    if (this.doc !== this.options.doc) this.doc.destroy();

    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
      this.ws = null;
    }

    this.pendingSaves.clear();
    this.committedGeneration = 0;
    this.latestPersistedSeq = 0;
    this.latestErrorSeq = 0;
    this.updateStatus('disconnected');
  }
}
