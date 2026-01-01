import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BranchTombstone, SessionTombstone } from "./types.js";

interface TombstoneEntryBase {
	type: string;
	sessionId: string;
	deletedAt: string;
	reason?: string;
}

interface SessionTombstoneEntry extends TombstoneEntryBase {
	type: "session_tombstone";
}

interface BranchTombstoneEntry extends TombstoneEntryBase {
	type: "branch_tombstone";
	rootEntryId: string;
}

type TombstoneEntry = SessionTombstoneEntry | BranchTombstoneEntry;

export function getTombstonePath(storeDir: string): string {
	return join(storeDir, "tombstones.jsonl");
}

export function readTombstones(storeDir: string): {
	sessions: Map<string, SessionTombstone>;
	branches: Map<string, BranchTombstone[]>;
} {
	const sessions = new Map<string, SessionTombstone>();
	const branches = new Map<string, BranchTombstone[]>();
	const tombstonePath = getTombstonePath(storeDir);

	if (!existsSync(tombstonePath)) {
		return { sessions, branches };
	}

	const content = readFileSync(tombstonePath, "utf-8");
	const lines = content.split("\n").filter((line) => line.trim().length > 0);

	for (const line of lines) {
		let entry: TombstoneEntry | null = null;
		try {
			entry = JSON.parse(line) as TombstoneEntry;
		} catch {
			continue;
		}

		if (!entry || typeof entry !== "object") {
			continue;
		}

		if (entry.type === "session_tombstone") {
			sessions.set(entry.sessionId, {
				sessionId: entry.sessionId,
				deletedAt: entry.deletedAt,
				reason: entry.reason,
			});
			continue;
		}

		if (entry.type === "branch_tombstone" && "rootEntryId" in entry) {
			const existing = branches.get(entry.sessionId) ?? [];
			existing.push({
				sessionId: entry.sessionId,
				rootEntryId: entry.rootEntryId,
				deletedAt: entry.deletedAt,
				reason: entry.reason,
			});
			branches.set(entry.sessionId, existing);
		}
	}

	return { sessions, branches };
}

export function appendSessionTombstone(storeDir: string, sessionId: string, reason?: string): void {
	const entry: SessionTombstoneEntry = {
		type: "session_tombstone",
		sessionId,
		deletedAt: new Date().toISOString(),
		reason,
	};
	appendFileSync(getTombstonePath(storeDir), `${JSON.stringify(entry)}\n`, "utf-8");
}

export function appendBranchTombstone(storeDir: string, sessionId: string, rootEntryId: string, reason?: string): void {
	const entry: BranchTombstoneEntry = {
		type: "branch_tombstone",
		sessionId,
		rootEntryId,
		deletedAt: new Date().toISOString(),
		reason,
	};
	appendFileSync(getTombstonePath(storeDir), `${JSON.stringify(entry)}\n`, "utf-8");
}
