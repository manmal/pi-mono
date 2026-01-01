import { SessionManager, type SessionManager as SessionManagerType } from "@mariozechner/pi-coding-agent";
import type {
	BranchTombstone,
	ResolveSessionResult,
	SessionSnapshot,
	SessionStore,
	StoredSessionInfo,
} from "./types.js";
import { buildSessionInfoFromEntries } from "./utils.js";

interface MemoryStoreOptions {
	name?: string;
}

export class MemorySessionStore implements SessionStore {
	readonly type = "memory" as const;
	readonly key: string;
	readonly supportsImport = false;
	private sessions = new Map<string, SessionManagerType>();
	private sessionTombstones = new Map<string, { deletedAt: string; reason?: string }>();
	private branchTombstones = new Map<string, BranchTombstone[]>();

	constructor(options: MemoryStoreOptions = {}) {
		this.key = options.name ?? "memory:default";
	}

	async listSessions(options: { includeDeleted?: boolean } = {}): Promise<StoredSessionInfo[]> {
		const includeDeleted = options.includeDeleted ?? false;
		const sessions: StoredSessionInfo[] = [];

		for (const [sessionId, manager] of this.sessions) {
			const header = manager.getHeader();
			if (!header) {
				continue;
			}
			const entries = manager.getEntries();
			const tombstone = this.sessionTombstones.get(sessionId);
			const info = buildSessionInfoFromEntries(header, entries);
			const stored: StoredSessionInfo = {
				...info,
				storeKey: this.key,
				deleted: !!tombstone,
				deletedAt: tombstone?.deletedAt,
			};
			if (includeDeleted || !stored.deleted) {
				sessions.push(stored);
			}
		}

		sessions.sort((a, b) => b.modified.getTime() - a.modified.getTime());
		return sessions;
	}

	async resolveSessionId(
		idOrPrefix: string,
		options: { includeDeleted?: boolean } = {},
	): Promise<ResolveSessionResult | null> {
		const sessions = await this.listSessions(options);
		const matches = sessions.filter((session) => session.id.startsWith(idOrPrefix));

		if (matches.length === 0) {
			return null;
		}
		if (matches.length > 1) {
			throw new Error(`Session id prefix is ambiguous: ${idOrPrefix}`);
		}
		return { id: matches[0].id, info: matches[0] };
	}

	async openSession(options: { sessionIdOrPrefix: string; includeDeleted?: boolean }): Promise<SessionManagerType> {
		const resolved = await this.resolveSessionId(options.sessionIdOrPrefix, options);
		if (!resolved) {
			throw new Error(`Session not found: ${options.sessionIdOrPrefix}`);
		}
		const manager = this.sessions.get(resolved.id);
		if (!manager) {
			throw new Error(`Session not found: ${resolved.id}`);
		}
		return manager;
	}

	createSession(cwd: string): Promise<SessionManagerType> {
		const manager = SessionManager.inMemory(cwd);
		this.sessions.set(manager.getSessionId(), manager);
		return Promise.resolve(manager);
	}

	async tombstoneSession(sessionId: string, options: { reason?: string } = {}): Promise<void> {
		this.sessionTombstones.set(sessionId, {
			deletedAt: new Date().toISOString(),
			reason: options.reason,
		});
	}

	async tombstoneBranch(sessionId: string, rootEntryId: string, options: { reason?: string } = {}): Promise<void> {
		const entry: BranchTombstone = {
			sessionId,
			rootEntryId,
			deletedAt: new Date().toISOString(),
			reason: options.reason,
		};
		const existing = this.branchTombstones.get(sessionId) ?? [];
		existing.push(entry);
		this.branchTombstones.set(sessionId, existing);
	}

	async getBranchTombstones(sessionId: string): Promise<BranchTombstone[]> {
		return this.branchTombstones.get(sessionId) ?? [];
	}

	async readSnapshot(sessionId: string): Promise<SessionSnapshot> {
		const manager = this.sessions.get(sessionId);
		if (!manager) {
			throw new Error(`Session not found: ${sessionId}`);
		}
		const header = manager.getHeader();
		if (!header) {
			throw new Error(`Session header missing for ${sessionId}`);
		}
		const entries = manager.getEntries();
		return { header, entries };
	}

	async writeSnapshot(_snapshot: SessionSnapshot): Promise<StoredSessionInfo> {
		throw new Error("Memory store does not support import");
	}

	register(manager: SessionManagerType): void {
		this.sessions.set(manager.getSessionId(), manager);
	}

	handleSessionIdChange(previousId: string, nextId: string, manager: SessionManagerType): void {
		this.sessions.delete(previousId);
		this.sessions.set(nextId, manager);
	}
}
