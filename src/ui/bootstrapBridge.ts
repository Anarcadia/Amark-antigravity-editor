import type { DocumentSnapshot, HostFileDescriptor } from '../shared/protocol.js';

export interface HostAppEventTarget {
  addEventListener: (type: string, listener: (payload: unknown) => void) => void;
  removeEventListener: (type: string, listener: (payload: unknown) => void) => void;
}

export interface PendingHostFileLaunch {
  seq: number;
  file: HostFileDescriptor;
  /** Populated as soon as `toolresult` arrives for this file launch */
  sessionId: string | null;
}

export interface BootstrapBridgeState {
  latestSessionId: string | null;
  latestToolSnapshot: (DocumentSnapshot & { deferredContent?: boolean }) | null;
  toolSnapshotSeq: number;
  pendingHostFile: PendingHostFileLaunch | null;
}

export type BootstrapBridgeListener = (state: BootstrapBridgeState) => void;

export function extractHostFileFromPayload(obj: unknown): HostFileDescriptor | null {
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  const candidate = (rec.file ?? rec.hostFile) as Record<string, unknown> | undefined;
  if (
    candidate &&
    typeof candidate.resourceUri === 'string' &&
    candidate.resourceUri.trim() &&
    typeof candidate.name === 'string'
  ) {
    return {
      name: candidate.name,
      resourceUri: candidate.resourceUri.trim(),
    };
  }
  return null;
}

/**
 * Shared reactive bridge between `main.tsx` pre-`connect()` startup and `AppRoot` lifecycle.
 *
 * Why this exists:
 * `@modelcontextprotocol/ext-apps` resolves `await mcpApp.connect()` immediately after sending
 * `ui/notifications/initialized`, BEFORE the parent frame posts back the one-shot `tool-input`
 * and `tool-result` notifications. Any event arriving between `createRoot().render(...)` and
 * React's asynchronous `useEffect` mount would be lost if stored in plain local variables.
 */
export interface BootstrapBridge {
  attach: (app: HostAppEventTarget) => () => void;
  getState: () => BootstrapBridgeState;
  subscribe: (listener: BootstrapBridgeListener) => () => void;
  consumePendingHostFile: (seq: number) => void;
  consumeToolSnapshot: (seq: number) => void;
}

export function createBootstrapBridge(): BootstrapBridge {
  let state: BootstrapBridgeState = {
    latestSessionId: null,
    latestToolSnapshot: null,
    toolSnapshotSeq: 0,
    pendingHostFile: null,
  };
  let nextHostSeq = 0;
  let nextSnapSeq = 0;
  let lastConsumedHostSeq = 0;
  let lastConsumedHostUri: string | null = null;
  let lastConsumedHostWithoutSid = false;
  let lastConsumedAtMs = 0;
  const listeners = new Set<BootstrapBridgeListener>();

  const emit = () => {
    const snapshot = { ...state };
    for (const fn of [...listeners]) {
      fn(snapshot);
    }
  };

  const onToolInput = (raw: unknown) => {
    const params = (raw && typeof raw === 'object' ? raw : {}) as {
      arguments?: Record<string, unknown>;
    };
    const hf = extractHostFileFromPayload(params.arguments);
    if (!hf) return;

    // Coalesce if an unconsumed launch for the exact same `resourceUri` is already pending
    if (
      state.pendingHostFile &&
      state.pendingHostFile.seq > lastConsumedHostSeq &&
      state.pendingHostFile.file.resourceUri === hf.resourceUri
    ) {
      return;
    }

    nextHostSeq += 1;
    state = {
      ...state,
      pendingHostFile: {
        seq: nextHostSeq,
        file: hf,
        // Never inherit a previous conversation's stale `state.latestSessionId` on `toolinput`;
        // wait for this invocation's `toolresult` to provide the authoritative `sessionId`.
        sessionId: null,
      },
    };
    emit();
  };

  const onToolResult = (raw: unknown) => {
    const result = (raw && typeof raw === 'object' ? raw : {}) as {
      structuredContent?: Record<string, unknown>;
    };
    const sc = result.structuredContent as
      | (DocumentSnapshot & { deferredContent?: boolean; hostFile?: HostFileDescriptor | null })
      | undefined;
    if (!sc) return;

    const sid = typeof sc.sessionId === 'string' && sc.sessionId.trim() ? sc.sessionId.trim() : null;
    const hf = extractHostFileFromPayload(sc);

    let nextPending = state.pendingHostFile;
    if (hf) {
      if (nextPending && nextPending.file.resourceUri === hf.resourceUri) {
        // Enrich existing `toolinput` launch with authoritative `sessionId` from `toolresult`
        nextPending = {
          ...nextPending,
          file: hf,
          sessionId: sid ?? nextPending.sessionId,
        };
      } else if (
        lastConsumedHostUri === hf.resourceUri &&
        Date.now() - lastConsumedAtMs < 3500 &&
        (!sid || !lastConsumedHostWithoutSid)
      ) {
        // Already consumed by fallback timer with same/default session; do not trigger a racing duplicate mount
        nextPending = null;
      } else {
        nextHostSeq += 1;
        nextPending = {
          seq: nextHostSeq,
          file: hf,
          sessionId: sid ?? state.latestSessionId,
        };
      }
    } else {
      // Explicit non-file tool call (e.g. `amark_open`) supersedes any stale pending host file
      nextPending = null;
    }

    const hasValidWorkspaceSnap = Boolean(sc.workspace);
    if (hasValidWorkspaceSnap) {
      nextSnapSeq += 1;
    }

    state = {
      latestSessionId: sid ?? state.latestSessionId,
      latestToolSnapshot: hasValidWorkspaceSnap ? sc : state.latestToolSnapshot,
      toolSnapshotSeq: hasValidWorkspaceSnap ? nextSnapSeq : state.toolSnapshotSeq,
      pendingHostFile: nextPending,
    };
    emit();
  };

  return {
    attach(app: HostAppEventTarget) {
      app.addEventListener('toolinput', onToolInput);
      app.addEventListener('toolresult', onToolResult);
      return () => {
        app.removeEventListener('toolinput', onToolInput);
        app.removeEventListener('toolresult', onToolResult);
      };
    },
    getState() {
      return { ...state };
    },
    subscribe(listener: BootstrapBridgeListener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    consumePendingHostFile(seq: number) {
      if (seq > lastConsumedHostSeq) {
        lastConsumedHostSeq = seq;
      }
      if (state.pendingHostFile && state.pendingHostFile.seq <= seq) {
        lastConsumedHostUri = state.pendingHostFile.file.resourceUri;
        lastConsumedHostWithoutSid = !state.pendingHostFile.sessionId;
        lastConsumedAtMs = Date.now();
        state = {
          ...state,
          pendingHostFile: null,
        };
      }
    },
    consumeToolSnapshot(seq: number) {
      if (state.toolSnapshotSeq <= seq) {
        state = {
          ...state,
          latestToolSnapshot: null,
        };
      }
    },
  };
}
