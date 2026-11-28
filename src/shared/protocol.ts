export type EditorMode = 'wysiwyg' | 'source';

export interface SelectionInfo {
  text: string;
  isEmpty: boolean;
  fromLine: number;
  toLine: number;
  mode: EditorMode;
}

export interface ReviewProposal {
  id: string;
  baseRevision: string;
  proposedContent: string;
  summary: string;
  createdAt: string;
}

export interface DirectoryEntry {
  name: string;
  path: string;
  kind: 'directory' | 'file';
  updatedAt?: string;
  size?: number;
}

export interface WorkspaceState {
  activeWorkspace: string;
  currentDir: string;
  parentDir: string | null;
  hostWorkspaces: string[];
  suggestedWorkspaces: string[];
  entries: DirectoryEntry[];
}

export interface DocumentSnapshot {
  hasActiveDocument: boolean;
  docId: string;
  filePath: string | null;
  title: string;
  content: string;
  revision: string;
  dirty: boolean;
  saving: boolean;
  lastSavedAt: string | null;
  externalModified: boolean;
  updatedAt: string;
  selection: SelectionInfo | null;
  pendingProposal: ReviewProposal | null;
  recentFiles: string[];
  workspace: WorkspaceState;
}

export interface BootConfig {
  wsPort?: number;
  wsToken?: string;
}

export type TransportKind = 'ws' | 'rpc' | 'connecting';

export type WsClientMessage =
  | { type: 'auth'; token: string }
  | { type: 'get_state' }
  | {
      type: 'sync';
      requestId?: string;
      docId: string;
      content: string;
      expectedRevision?: string;
      selection?: SelectionInfo | null;
    }
  | { type: 'save'; requestId?: string; docId: string; saveAsPath?: string }
  | { type: 'save_copy'; requestId?: string; docId?: string; targetPath: string }
  | { type: 'open_file'; requestId?: string; filePath: string }
  | { type: 'browse_dir'; requestId?: string; dirPath?: string; setAsWorkspace?: boolean }
  | {
      type: 'create_file';
      requestId?: string;
      dirPath?: string;
      fileName: string;
      initialContent?: string;
    }
  | { type: 'close_to_workspace'; requestId?: string }
  | { type: 'review'; requestId?: string; docId: string; decision: 'accept' | 'reject' }
  | { type: 'ping' };

export type WsServerMessage =
  | { type: 'auth_ok' }
  | { type: 'auth_error'; message: string }
  | { type: 'state'; snapshot: DocumentSnapshot }
  | {
      type: 'sync_ack';
      requestId?: string;
      revision: string;
      dirty: boolean;
      conflict?: boolean;
      snapshot?: DocumentSnapshot;
    }
  | { type: 'error'; requestId?: string; code: string; message: string }
  | { type: 'pong' };
