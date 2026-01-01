import type { SessionEntry, SessionHeader, SessionInfo, SessionManager } from "@mariozechner/pi-coding-agent";

export type StoreSpec =
	| { type: "dir"; dir?: string; name?: string; agentDir?: string }
	| { type: "memory"; name?: string };

export type StoreType = StoreSpec["type"] | "custom";

export interface StoredSessionInfo extends SessionInfo {
	storeKey: string;
	deleted?: boolean;
	deletedAt?: string;
}

export interface SessionTombstone {
	sessionId: string;
	deletedAt: string;
	reason?: string;
}

export interface BranchTombstone {
	sessionId: string;
	rootEntryId: string;
	deletedAt: string;
	reason?: string;
}

export interface SessionSnapshot {
	header: SessionHeader;
	entries: SessionEntry[];
}

export interface ResolveSessionResult {
	id: string;
	info: StoredSessionInfo;
}

export interface SessionStore {
	readonly type: StoreType;
	readonly key: string;
	readonly supportsImport: boolean;

	listSessions(options?: { cwd?: string; includeDeleted?: boolean }): Promise<StoredSessionInfo[]>;
	resolveSessionId(
		idOrPrefix: string,
		options?: { cwd?: string; includeDeleted?: boolean },
	): Promise<ResolveSessionResult | null>;
	openSession(options: { sessionIdOrPrefix: string; cwd?: string; includeDeleted?: boolean }): Promise<SessionManager>;
	openSessionByPath?(path: string): Promise<SessionManager>;
	createSession(cwd: string): Promise<SessionManager>;
	tombstoneSession(sessionId: string, options?: { cwd?: string; reason?: string }): Promise<void>;
	tombstoneBranch(sessionId: string, rootEntryId: string, options?: { cwd?: string; reason?: string }): Promise<void>;
	getBranchTombstones(sessionId: string, options?: { cwd?: string }): Promise<BranchTombstone[]>;
	readSnapshot(sessionId: string, options?: { cwd?: string }): Promise<SessionSnapshot>;
	writeSnapshot(
		snapshot: SessionSnapshot,
		options?: { cwd?: string; preserveId?: boolean },
	): Promise<StoredSessionInfo>;
	handleSessionIdChange?(previousId: string, nextId: string, manager: SessionManager): void;
}
