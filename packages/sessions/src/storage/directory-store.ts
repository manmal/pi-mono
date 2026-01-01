import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type SessionEntry, type SessionHeader, SessionManager } from "@mariozechner/pi-coding-agent";
import { resolveSessionDir } from "../utils/paths.js";
import { appendBranchTombstone, appendSessionTombstone, readTombstones } from "./tombstones.js";
import type {
	BranchTombstone,
	ResolveSessionResult,
	SessionSnapshot,
	SessionStore,
	StoredSessionInfo,
} from "./types.js";
import { buildSessionInfoFromEntries, buildSnapshot } from "./utils.js";

interface DirectoryStoreOptions {
	sessionDir?: string;
	defaultCwd?: string;
	agentDir?: string;
	name?: string;
}

export class DirectorySessionStore implements SessionStore {
	readonly type = "dir" as const;
	readonly key: string;
	readonly supportsImport = true;
	private sessionDir?: string;
	private defaultCwd: string;
	private agentDir?: string;

	constructor(options: DirectoryStoreOptions = {}) {
		this.sessionDir = options.sessionDir;
		this.defaultCwd = options.defaultCwd ?? process.cwd();
		this.agentDir = options.agentDir;
		this.key = options.name ?? (this.sessionDir ? `dir:${this.sessionDir}` : `dir:${this.agentDir ?? "default"}`);
	}

	private getSessionDir(cwd?: string): string {
		if (this.sessionDir) {
			if (!existsSync(this.sessionDir)) {
				mkdirSync(this.sessionDir, { recursive: true });
			}
			return this.sessionDir;
		}
		const resolvedCwd = cwd ?? this.defaultCwd;
		return resolveSessionDir(resolvedCwd, this.agentDir);
	}

	async listSessions(options: { cwd?: string; includeDeleted?: boolean } = {}): Promise<StoredSessionInfo[]> {
		const dir = this.getSessionDir(options.cwd);
		const tombstones = readTombstones(dir);
		const sessions = SessionManager.list(options.cwd ?? this.defaultCwd, dir);
		const includeDeleted = options.includeDeleted ?? false;

		return sessions
			.map((session) => {
				const tombstone = tombstones.sessions.get(session.id);
				return {
					...session,
					storeKey: this.key,
					deleted: !!tombstone,
					deletedAt: tombstone?.deletedAt,
				};
			})
			.filter((session) => includeDeleted || !session.deleted);
	}

	async resolveSessionId(
		idOrPrefix: string,
		options: { cwd?: string; includeDeleted?: boolean } = {},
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

	async openSession(options: {
		sessionIdOrPrefix: string;
		cwd?: string;
		includeDeleted?: boolean;
	}): Promise<SessionManager> {
		const resolved = await this.resolveSessionId(options.sessionIdOrPrefix, options);
		if (!resolved) {
			throw new Error(`Session not found: ${options.sessionIdOrPrefix}`);
		}
		return SessionManager.open(resolved.info.path, this.sessionDir);
	}

	openSessionByPath(path: string): Promise<SessionManager> {
		return Promise.resolve(SessionManager.open(path, this.sessionDir));
	}

	createSession(cwd: string): Promise<SessionManager> {
		const dir = this.getSessionDir(cwd);
		return Promise.resolve(SessionManager.create(cwd, dir));
	}

	async tombstoneSession(sessionId: string, options: { cwd?: string; reason?: string } = {}): Promise<void> {
		const dir = this.getSessionDir(options.cwd);
		appendSessionTombstone(dir, sessionId, options.reason);
	}

	async tombstoneBranch(
		sessionId: string,
		rootEntryId: string,
		options: { cwd?: string; reason?: string } = {},
	): Promise<void> {
		const dir = this.getSessionDir(options.cwd);
		appendBranchTombstone(dir, sessionId, rootEntryId, options.reason);
	}

	async getBranchTombstones(sessionId: string, options: { cwd?: string } = {}): Promise<BranchTombstone[]> {
		const dir = this.getSessionDir(options.cwd);
		const tombstones = readTombstones(dir);
		return tombstones.branches.get(sessionId) ?? [];
	}

	async readSnapshot(sessionId: string, options: { cwd?: string } = {}): Promise<SessionSnapshot> {
		const resolved = await this.resolveSessionId(sessionId, { cwd: options.cwd, includeDeleted: true });
		if (!resolved) {
			throw new Error(`Session not found: ${sessionId}`);
		}
		const manager = SessionManager.open(resolved.info.path, this.sessionDir);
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
		const dir = this.getSessionDir(options.cwd ?? snapshot.header.cwd);
		const preserveId = options.preserveId ?? true;
		const header = { ...snapshot.header };
		let sessionId = header.id;

		if (!preserveId) {
			sessionId = randomUUID();
			header.id = sessionId;
		}

		const fileTimestamp = new Date().toISOString().replace(/[:.]/g, "-");
		const filePath = join(dir, `${fileTimestamp}_${sessionId}.jsonl`);

		if (existsSync(filePath)) {
			throw new Error(`Session file already exists: ${filePath}`);
		}

		const content = buildSnapshot(header, snapshot.entries);
		writeFileSync(filePath, content, "utf-8");

		const info = buildSessionInfoFromEntries(header as SessionHeader, snapshot.entries as SessionEntry[], filePath);
		return {
			...info,
			storeKey: this.key,
		};
	}
}
