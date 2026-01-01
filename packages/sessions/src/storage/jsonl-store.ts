import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type SessionEntry, type SessionHeader, SessionManager } from "@mariozechner/pi-coding-agent";
import { appendBranchTombstone, appendSessionTombstone, readTombstones } from "./tombstones.js";
import type {
	BranchTombstone,
	ResolveSessionResult,
	SessionSnapshot,
	SessionStore,
	StoredSessionInfo,
} from "./types.js";
import { buildSessionInfoFromEntries, buildSnapshot } from "./utils.js";

interface JsonlStoreOptions {
	rootDir: string;
	sessionFileName?: string;
	logFileName?: string;
	name?: string;
}

export class JsonlSessionStore implements SessionStore {
	readonly type = "custom" as const;
	readonly key: string;
	readonly supportsImport = true;
	private rootDir: string;
	private sessionFileName: string;
	private logFileName: string;

	constructor(options: JsonlStoreOptions) {
		this.rootDir = options.rootDir;
		this.sessionFileName = options.sessionFileName ?? "context.jsonl";
		this.logFileName = options.logFileName ?? "log.jsonl";
		this.key = options.name ?? `jsonl:${this.rootDir}`;
	}

	private ensureDir(dir: string): void {
		if (!existsSync(dir)) {
			mkdirSync(dir, { recursive: true });
		}
	}

	async listSessions(options: { includeDeleted?: boolean } = {}): Promise<StoredSessionInfo[]> {
		if (!existsSync(this.rootDir)) {
			return [];
		}
		const tombstones = readTombstones(this.rootDir);
		const includeDeleted = options.includeDeleted ?? false;
		const results: StoredSessionInfo[] = [];

		for (const entry of readdirSync(this.rootDir, { withFileTypes: true })) {
			if (!entry.isDirectory()) {
				continue;
			}
			const sessionPath = join(this.rootDir, entry.name, this.sessionFileName);
			if (!existsSync(sessionPath)) {
				continue;
			}
			const manager = SessionManager.open(sessionPath, join(this.rootDir, entry.name));
			const header = manager.getHeader() as SessionHeader | null;
			if (!header) {
				continue;
			}
			const sessionEntries = manager.getEntries() as SessionEntry[];
			const info = buildSessionInfoFromEntries(header, sessionEntries, sessionPath);
			const tombstone = tombstones.sessions.get(info.id);
			const stored: StoredSessionInfo = {
				...info,
				storeKey: this.key,
				deleted: !!tombstone,
				deletedAt: tombstone?.deletedAt,
			};
			if (includeDeleted || !stored.deleted) {
				results.push(stored);
			}
		}

		results.sort((a, b) => b.modified.getTime() - a.modified.getTime());
		return results;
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

	async openSession(options: { sessionIdOrPrefix: string; includeDeleted?: boolean }): Promise<SessionManager> {
		const resolved = await this.resolveSessionId(options.sessionIdOrPrefix, options);
		if (!resolved) {
			throw new Error(`Session not found: ${options.sessionIdOrPrefix}`);
		}
		return this.openSessionByPath(resolved.info.path);
	}

	openSessionByPath(path: string): Promise<SessionManager> {
		const sessionDir = dirname(path);
		if (existsSync(path)) {
			return Promise.resolve(SessionManager.open(path, sessionDir));
		}
		this.ensureDir(sessionDir);
		const manager = SessionManager.create(sessionDir, sessionDir);
		manager.setSessionFile(path);
		return Promise.resolve(manager);
	}

	getLogPathForPath(sessionPath: string): string {
		return join(dirname(sessionPath), this.logFileName);
	}

	async getLogPathForSession(sessionIdOrPrefix: string): Promise<string> {
		const resolved = await this.resolveSessionId(sessionIdOrPrefix, { includeDeleted: true });
		if (!resolved) {
			throw new Error(`Session not found: ${sessionIdOrPrefix}`);
		}
		return this.getLogPathForPath(resolved.info.path);
	}

	createSession(cwd: string): Promise<SessionManager> {
		const sessionId = randomUUID();
		const sessionDir = join(this.rootDir, sessionId);
		const sessionPath = join(sessionDir, this.sessionFileName);
		this.ensureDir(sessionDir);
		const manager = SessionManager.create(cwd, sessionDir);
		manager.setSessionFile(sessionPath);
		return Promise.resolve(manager);
	}

	async tombstoneSession(sessionId: string, options: { reason?: string } = {}): Promise<void> {
		this.ensureDir(this.rootDir);
		appendSessionTombstone(this.rootDir, sessionId, options.reason);
	}

	async tombstoneBranch(sessionId: string, rootEntryId: string, options: { reason?: string } = {}): Promise<void> {
		this.ensureDir(this.rootDir);
		appendBranchTombstone(this.rootDir, sessionId, rootEntryId, options.reason);
	}

	async getBranchTombstones(sessionId: string): Promise<BranchTombstone[]> {
		const tombstones = readTombstones(this.rootDir);
		return tombstones.branches.get(sessionId) ?? [];
	}

	async readSnapshot(sessionId: string): Promise<SessionSnapshot> {
		const resolved = await this.resolveSessionId(sessionId, { includeDeleted: true });
		if (!resolved) {
			throw new Error(`Session not found: ${sessionId}`);
		}
		const manager = SessionManager.open(resolved.info.path, dirname(resolved.info.path));
		const header = manager.getHeader();
		if (!header) {
			throw new Error(`Session header missing for ${sessionId}`);
		}
		const entries = manager.getEntries();
		return { header, entries };
	}

	async writeSnapshot(
		snapshot: SessionSnapshot,
		options: { cwd?: string; preserveId?: boolean } = {},
	): Promise<StoredSessionInfo> {
		const preserveId = options.preserveId ?? true;
		const header = { ...snapshot.header };
		let sessionId = header.id;

		if (!preserveId) {
			sessionId = randomUUID();
			header.id = sessionId;
		}

		const sessionDir = join(this.rootDir, sessionId);
		this.ensureDir(sessionDir);
		const sessionPath = join(sessionDir, this.sessionFileName);
		if (existsSync(sessionPath)) {
			throw new Error(`Session file already exists: ${sessionPath}`);
		}

		header.cwd = options.cwd ?? header.cwd;
		const content = buildSnapshot(header, snapshot.entries);
		writeFileSync(sessionPath, content, "utf-8");
		const info = buildSessionInfoFromEntries(header, snapshot.entries, sessionPath);
		return {
			...info,
			storeKey: this.key,
		};
	}
}
