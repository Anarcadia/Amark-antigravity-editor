export interface ConnectableMcpApp {
  connect: (transport?: undefined, options?: { timeout?: number }) => Promise<void>;
}

export interface HostConnectorDiagnostics {
  bootStartMs: number;
  hostConnectMs: number;
  hostConnectOk: boolean;
  hostConnectAttempts: number;
  hostConnectRecoveredLater: boolean;
  hostConnectError: string | null;
}

export interface HostConnectorOptions {
  initialTimeoutMs?: number;
  retryTimeoutMs?: number;
  retryDelaysMs?: number[];
  isEmbedded?: boolean;
  now?: () => number;
}

export interface HostConnector {
  connectInitial: () => Promise<boolean>;
  retryNow: () => Promise<boolean>;
  isConnected: () => boolean;
  getDiagnostics: () => HostConnectorDiagnostics;
  subscribeConnected: (listener: () => void) => () => void;
  dispose: () => void;
}

const DEFAULT_INITIAL_TIMEOUT_MS = 2200;
const DEFAULT_RETRY_TIMEOUT_MS = 3000;
const DEFAULT_RETRY_DELAYS_MS = [600, 1500, 3000, 5000];

function detectEmbeddedFrame(): boolean {
  try {
    return typeof window !== 'undefined' && Boolean(window.parent) && window.parent !== window;
  } catch {
    return true;
  }
}

/**
 * Manages MCP App host `ui/initialize` handshake with a bounded cold-start timeout
 * and silent exponential-backoff recovery so first-open renderer races never lock
 * the UI behind the SDK's 60-second default request timeout.
 */
export function createHostConnector(
  app: ConnectableMcpApp,
  opts?: HostConnectorOptions
): HostConnector {
  const initialTimeoutMs = opts?.initialTimeoutMs ?? DEFAULT_INITIAL_TIMEOUT_MS;
  const retryTimeoutMs = opts?.retryTimeoutMs ?? DEFAULT_RETRY_TIMEOUT_MS;
  const retryDelaysMs = opts?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const isEmbedded = opts?.isEmbedded ?? detectEmbeddedFrame();
  const now = opts?.now ?? (() => Date.now());

  const bootStartMs = now();
  let connected = false;
  let initialAttemptDone = false;
  let attempts = 0;
  let hostConnectMs = 0;
  let recoveredLater = false;
  let lastError: string | null = null;
  let inFlight: Promise<boolean> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryIndex = 0;
  let disposed = false;

  const listeners = new Set<() => void>();

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const notifyConnected = () => {
    for (const fn of [...listeners]) {
      try {
        fn();
      } catch {
        // isolate subscriber errors
      }
    }
  };

  const runAttempt = (timeoutMs: number, isRecovery: boolean): Promise<boolean> => {
    if (disposed) return Promise.resolve(false);
    if (connected) return Promise.resolve(true);
    if (inFlight) return inFlight;

    attempts += 1;
    const attemptStart = now();
    const p = (async (): Promise<boolean> => {
      try {
        await app.connect(undefined, { timeout: timeoutMs });
        connected = true;
        lastError = null;
        clearRetryTimer();
        if (!initialAttemptDone) {
          hostConnectMs = Math.max(0, now() - attemptStart);
        } else if (isRecovery) {
          recoveredLater = true;
        }
        if (isRecovery && !disposed) {
          notifyConnected();
        }
        return true;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (!initialAttemptDone) {
          hostConnectMs = Math.max(0, now() - attemptStart);
        }
        return false;
      } finally {
        inFlight = null;
      }
    })();

    inFlight = p;
    return p;
  };

  const scheduleNextRetry = () => {
    if (disposed || connected || !isEmbedded) return;
    if (retryIndex >= retryDelaysMs.length) return;
    clearRetryTimer();
    const delay = retryDelaysMs[retryIndex++];
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (disposed || connected) return;
      void runAttempt(retryTimeoutMs, true).then((ok) => {
        if (!ok && !disposed && !connected) {
          scheduleNextRetry();
        }
      });
    }, delay);
  };

  return {
    async connectInitial(): Promise<boolean> {
      const ok = await runAttempt(initialTimeoutMs, false);
      initialAttemptDone = true;
      if (!ok && !disposed) {
        scheduleNextRetry();
      }
      return ok;
    },

    async retryNow(): Promise<boolean> {
      if (disposed) return false;
      if (connected) return true;
      clearRetryTimer();
      const ok = await runAttempt(retryTimeoutMs, true);
      if (!ok && !disposed && !connected) {
        scheduleNextRetry();
      }
      return ok;
    },

    isConnected(): boolean {
      return connected;
    },

    getDiagnostics(): HostConnectorDiagnostics {
      return {
        bootStartMs,
        hostConnectMs,
        hostConnectOk: connected,
        hostConnectAttempts: attempts,
        hostConnectRecoveredLater: recoveredLater,
        hostConnectError: lastError,
      };
    },

    subscribeConnected(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    dispose(): void {
      disposed = true;
      clearRetryTimer();
      listeners.clear();
    },
  };
}
