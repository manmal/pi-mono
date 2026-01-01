import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Message } from "@mariozechner/pi-ai";
import { SessionManager } from "@mariozechner/pi-coding-agent";
import { DirectorySessionStore } from "../src/storage/directory-store.js";
import { JsonlSessionStore } from "../src/storage/jsonl-store.js";
import { MemorySessionStore } from "../src/storage/memory-store.js";

function createUserMessage(text: string): Message {
	return {
		role: "user",
		content: text,
		timestamp: Date.now(),
	};
}

test("DirectorySessionStore supports create/list/resolve/tombstone", async () => {
	const sessionDir = mkdtempSync(join(tmpdir(), "pi-sessions-"));
	try {
		const store = new DirectorySessionStore({ sessionDir });
		const manager = await store.createSession(sessionDir);
		manager.appendMessage(createUserMessage("hello"));

		const list = await store.listSessions();
		assert.equal(list.length, 1);

		const prefix = list[0].id.slice(0, 8);
		const resolved = await store.resolveSessionId(prefix);
		assert.ok(resolved);

		await store.tombstoneSession(resolved.id);
		const visible = await store.listSessions();
		assert.equal(visible.length, 0);

		const all = await store.listSessions({ includeDeleted: true });
		assert.equal(all.length, 1);
		assert.equal(all[0].deleted, true);
	} finally {
		rmSync(sessionDir, { recursive: true, force: true });
	}
});

test("DirectorySessionStore tracks branch tombstones", async () => {
	const sessionDir = mkdtempSync(join(tmpdir(), "pi-sessions-"));
	try {
		const store = new DirectorySessionStore({ sessionDir });
		const manager = await store.createSession(sessionDir);
		const entryId = manager.appendMessage(createUserMessage("branch"));
		const sessionId = manager.getSessionId();

		await store.tombstoneBranch(sessionId, entryId, { reason: "test" });
		const tombstones = await store.getBranchTombstones(sessionId);
		assert.equal(tombstones.length, 1);
		assert.equal(tombstones[0].rootEntryId, entryId);
	} finally {
		rmSync(sessionDir, { recursive: true, force: true });
	}
});

test("MemorySessionStore supports create/list/resolve/tombstone", async () => {
	const store = new MemorySessionStore();
	const manager = await store.createSession(process.cwd());
	manager.appendMessage(createUserMessage("memory"));

	const list = await store.listSessions();
	assert.equal(list.length, 1);

	const prefix = list[0].id.slice(0, 8);
	const resolved = await store.resolveSessionId(prefix);
	assert.ok(resolved);

	await store.tombstoneSession(resolved.id);
	const visible = await store.listSessions();
	assert.equal(visible.length, 0);

	const all = await store.listSessions({ includeDeleted: true });
	assert.equal(all.length, 1);
	assert.equal(all[0].deleted, true);
});

test("JsonlSessionStore uses context.jsonl per session", async () => {
	const rootDir = mkdtempSync(join(tmpdir(), "pi-sessions-jsonl-"));
	const channelId = "C123";
	const channelDir = join(rootDir, channelId);
	const contextPath = join(channelDir, "context.jsonl");
	try {
		const store = new JsonlSessionStore({ rootDir });
		const manager = await store.openSessionByPath(contextPath);
		manager.appendMessage(createUserMessage("hello"));

		const reloaded = SessionManager.open(contextPath, channelDir);
		const header = reloaded.getHeader();
		assert.ok(header);
		assert.equal(header?.cwd ?? null, channelDir);

		const list = await store.listSessions();
		assert.equal(list.length, 1);
		assert.equal(list[0].path, contextPath);
	} finally {
		rmSync(rootDir, { recursive: true, force: true });
	}
});
