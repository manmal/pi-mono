import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { RpcCommand, RpcHookUIResponse, SessionManager } from "@mariozechner/pi-coding-agent";
import type { SessionHost } from "../host/session-host.js";
import { DirectorySessionStore } from "../storage/directory-store.js";
import { MemorySessionStore } from "../storage/memory-store.js";
import type { SessionStore, StoreSpec } from "../storage/types.js";
import { buildSessionState, handleAgentCommand } from "./command-handler.js";
import type { SessionHostCommand, SessionRpcCommand, SessionRpcRequest, SessionRpcResponse } from "./types.js";

const MAX_BODY_SIZE = 10 * 1024 * 1024;

interface ServerConfig {
	host: string;
	port: number;
}

interface ResponseSink {
	write(payload: object): void;
	close(): void;
	isClosed(): boolean;
}

class NdjsonSink implements ResponseSink {
	private res: ServerResponse;
	private closed = false;

	constructor(res: ServerResponse) {
		this.res = res;
	}

	write(payload: object): void {
		if (this.closed) {
			return;
		}
		this.res.write(`${JSON.stringify(payload)}\n`);
	}

	close(): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.res.end();
	}

	isClosed(): boolean {
		return this.closed;
	}
}

class JsonSink implements ResponseSink {
	private res: ServerResponse;
	private closed = false;

	constructor(res: ServerResponse) {
		this.res = res;
	}

	write(payload: object): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.res.end(JSON.stringify(payload));
	}

	close(): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.res.end();
	}

	isClosed(): boolean {
		return this.closed;
	}
}

function successResponse(
	id: string | undefined,
	command: string,
	data?: object,
	sessionId?: string,
): SessionRpcResponse {
	if (data === undefined) {
		return { id, type: "response", command, success: true, sessionId };
	}
	return { id, type: "response", command, success: true, data, sessionId };
}

function errorResponse(
	id: string | undefined,
	command: string,
	message: string,
	sessionId?: string,
): SessionRpcResponse {
	return { id, type: "response", command, success: false, error: message, sessionId };
}

function isSessionHostCommand(command: SessionRpcCommand): command is SessionHostCommand {
	switch (command.type) {
		case "create_session":
		case "open_session":
		case "open_session_by_path":
		case "list_sessions":
		case "tombstone_session":
		case "tombstone_branch":
		case "get_tree":
		case "navigate_tree":
		case "export_session":
			return true;
		default:
			return false;
	}
}

function isHookUiResponse(command: SessionRpcCommand): command is RpcHookUIResponse {
	return command.type === "hook_ui_response";
}

function isRpcCommand(command: SessionRpcCommand): command is RpcCommand {
	return !isSessionHostCommand(command) && !isHookUiResponse(command);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
	return new Promise((resolve, reject) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk.toString();
			if (body.length > MAX_BODY_SIZE) {
				reject(new Error("Request body too large"));
			}
		});
		req.on("end", () => {
			try {
				resolve(JSON.parse(body));
			} catch (error) {
				reject(error);
			}
		});
		req.on("error", (error) => reject(error));
	});
}

type SessionTree = ReturnType<SessionManager["getTree"]>;

function filterTree(tree: SessionTree, tombstones: Set<string>): SessionTree {
	const result: SessionTree = [];
	for (const node of tree) {
		if (tombstones.has(node.entry.id)) {
			continue;
		}
		const children = filterTree(node.children, tombstones);
		result.push({ ...node, children });
	}
	return result;
}

function isTombstonedTarget(sessionManager: SessionManager, targetId: string, tombstones: Set<string>): boolean {
	let current = sessionManager.getEntry(targetId);
	while (current) {
		if (tombstones.has(current.id)) {
			return true;
		}
		if (!current.parentId) {
			return false;
		}
		current = sessionManager.getEntry(current.parentId);
	}
	return false;
}

function shouldWaitForIdle(command: SessionRpcCommand): boolean {
	return command.type === "prompt";
}

export class SessionServer {
	private host: SessionHost;
	private stores: Map<string, SessionStore>;

	constructor(host: SessionHost) {
		this.host = host;
		this.stores = new Map();
		this.registerStore(host.getStore());
	}

	registerStore(store: SessionStore): void {
		this.stores.set(store.key, store);
	}

	resolveStore(spec?: StoreSpec): SessionStore {
		if (!spec) {
			return this.host.getStore();
		}
		const key =
			spec.type === "dir"
				? (spec.name ?? (spec.dir ? `dir:${spec.dir}` : `dir:${spec.agentDir ?? "default"}`))
				: (spec.name ?? "memory:default");
		const existing = this.stores.get(key);
		if (existing) {
			return existing;
		}
		try {
			const store = this.host.getStore(spec);
			this.registerStore(store);
			return store;
		} catch {
			// Fall through to create a store for this spec
		}
		let store: SessionStore;
		if (spec.type === "dir") {
			store = new DirectorySessionStore({
				sessionDir: spec.dir,
				agentDir: spec.agentDir,
				name: spec.name,
			});
		} else {
			store = new MemorySessionStore({ name: spec.name });
		}
		this.stores.set(store.key, store);
		this.host.registerStore(store);
		return store;
	}

	async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const url = new URL(req.url ?? "", `http://${req.headers.host ?? "localhost"}`);
		if (req.method !== "POST" || url.pathname !== "/rpc") {
			res.statusCode = 404;
			res.end("Not found");
			return;
		}

		let payload: SessionRpcRequest;
		try {
			const body = await readJsonBody(req);
			if (!body || typeof body !== "object" || !("command" in body)) {
				throw new Error("Invalid request body");
			}
			payload = body as SessionRpcRequest;
			if (
				!payload.command ||
				typeof payload.command !== "object" ||
				!("type" in payload.command) ||
				typeof (payload.command as { type?: unknown }).type !== "string"
			) {
				throw new Error("Invalid command");
			}
		} catch (error) {
			res.statusCode = 400;
			res.end(JSON.stringify({ error: (error as Error).message }));
			return;
		}

		const stream = payload.stream ?? false;
		const sink: ResponseSink = stream ? new NdjsonSink(res) : new JsonSink(res);
		if (stream) {
			res.writeHead(200, {
				"Content-Type": "application/x-ndjson; charset=utf-8",
				"Cache-Control": "no-cache",
				Connection: "keep-alive",
			});
			res.on("close", () => {
				sink.close();
			});
		} else {
			res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
		}

		try {
			await this.routeCommand(payload, sink);
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unknown error";
			sink.write(errorResponse(payload.id, payload.command.type, message));
		} finally {
			sink.close();
		}
	}

	private async routeCommand(payload: SessionRpcRequest, sink: ResponseSink): Promise<void> {
		const command = payload.command;
		const store = this.resolveStore(payload.store);

		if (isSessionHostCommand(command)) {
			await this.handleHostCommand(payload, command, store, sink);
			return;
		}

		if (isHookUiResponse(command)) {
			await this.handleHookUiResponse(payload, command, store, sink);
			return;
		}

		if (isRpcCommand(command)) {
			await this.handleRpcCommand(payload, command, store, sink);
			return;
		}
	}

	private async handleHostCommand(
		payload: SessionRpcRequest,
		command: SessionHostCommand,
		store: SessionStore,
		sink: ResponseSink,
	): Promise<void> {
		switch (command.type) {
			case "create_session": {
				const initOptions = command.options ?? {};
				if (payload.cwd && !initOptions.cwd) {
					initOptions.cwd = payload.cwd;
				}
				const running = await this.host.createSession({ store, initOptions });
				const response = successResponse(
					payload.id,
					"create_session",
					{
						sessionId: running.sessionId,
						state: buildSessionState(running.session),
					},
					running.sessionId,
				);
				sink.write(response);
				return;
			}
			case "open_session": {
				const running = await this.host.openSession({
					store,
					sessionIdOrPrefix: command.sessionId,
					cwd: payload.cwd,
				});
				const response = successResponse(
					payload.id,
					"open_session",
					{
						sessionId: running.sessionId,
						state: buildSessionState(running.session),
					},
					running.sessionId,
				);
				sink.write(response);
				return;
			}
			case "open_session_by_path": {
				const running = await this.host.openSessionByPath(command.sessionPath, store);
				const response = successResponse(
					payload.id,
					"open_session_by_path",
					{
						sessionId: running.sessionId,
						state: buildSessionState(running.session),
					},
					running.sessionId,
				);
				sink.write(response);
				return;
			}
			case "list_sessions": {
				const sessions = await this.host.listSessions({
					store,
					cwd: payload.cwd,
					includeDeleted: command.includeDeleted,
				});
				const response = successResponse(payload.id, "list_sessions", { sessions });
				sink.write(response);
				return;
			}
			case "tombstone_session": {
				await this.host.tombstoneSession(command.sessionId, {
					store,
					cwd: payload.cwd,
					reason: command.reason,
				});
				sink.write(successResponse(payload.id, "tombstone_session"));
				return;
			}
			case "tombstone_branch": {
				await this.host.tombstoneBranch(command.sessionId, command.rootEntryId, {
					store,
					cwd: payload.cwd,
					reason: command.reason,
				});
				sink.write(successResponse(payload.id, "tombstone_branch"));
				return;
			}
			case "get_tree": {
				const running = await this.host.openSession({
					store,
					sessionIdOrPrefix: command.sessionId,
					cwd: payload.cwd,
				});
				const tombstones = await this.host.getBranchTombstones(command.sessionId, {
					store,
					cwd: payload.cwd,
				});
				const tree = command.includeDeleted
					? running.sessionManager.getTree()
					: filterTree(running.sessionManager.getTree(), tombstones);
				sink.write(
					successResponse(
						payload.id,
						"get_tree",
						{
							tree,
							leafId: running.sessionManager.getLeafId(),
						},
						running.sessionId,
					),
				);
				return;
			}
			case "navigate_tree": {
				const running = await this.host.openSession({
					store,
					sessionIdOrPrefix: command.sessionId,
					cwd: payload.cwd,
				});
				const tombstones = await this.host.getBranchTombstones(command.sessionId, {
					store,
					cwd: payload.cwd,
				});
				if (isTombstonedTarget(running.sessionManager, command.targetId, tombstones)) {
					sink.write(errorResponse(payload.id, "navigate_tree", "Target entry is tombstoned", running.sessionId));
					return;
				}
				const result = await running.session.navigateTree(command.targetId, {
					summarize: command.summarize,
					customInstructions: command.customInstructions,
				});
				sink.write(
					successResponse(
						payload.id,
						"navigate_tree",
						{
							editorText: result.editorText,
							cancelled: result.cancelled,
							aborted: result.aborted,
							summaryEntry: result.summaryEntry,
						},
						running.sessionId,
					),
				);
				return;
			}
			case "export_session": {
				const targetStore = this.resolveStore(command.targetStore);
				const info = await this.host.exportSession({
					sessionIdOrPrefix: command.sessionId,
					sourceStore: store,
					targetStore,
					preserveId: command.preserveId,
					cwd: payload.cwd,
				});
				sink.write(successResponse(payload.id, "export_session", { session: info }));
				return;
			}
		}
	}

	private async handleHookUiResponse(
		payload: SessionRpcRequest,
		command: RpcHookUIResponse,
		store: SessionStore,
		sink: ResponseSink,
	): Promise<void> {
		const sessionId = payload.sessionId;
		if (!sessionId) {
			sink.write(errorResponse(payload.id, command.type, "sessionId is required"));
			return;
		}
		const running = this.host.resolveRunningSession(sessionId, store);
		if (!running) {
			sink.write(errorResponse(payload.id, command.type, `Session not active: ${sessionId}`));
			return;
		}
		const handled = running.channel.handleHookResponse(command);
		if (!handled) {
			sink.write(
				errorResponse(payload.id, command.type, `Hook UI request not found: ${command.id}`, running.sessionId),
			);
			return;
		}
		sink.write(successResponse(payload.id, command.type, undefined, running.sessionId));
	}

	private async handleRpcCommand(
		payload: SessionRpcRequest,
		command: RpcCommand,
		store: SessionStore,
		sink: ResponseSink,
	): Promise<void> {
		const sessionId = payload.sessionId;
		if (!sessionId) {
			sink.write(errorResponse(payload.id, command.type, "sessionId is required"));
			return;
		}

		const running = await this.host.openSession({
			store,
			sessionIdOrPrefix: sessionId,
			cwd: payload.cwd,
		});

		await running.lock.run(async () => {
			const beforeId = running.sessionId;
			const useStream = payload.stream ?? false;
			if (useStream) {
				running.channel.attachSink(sink);
			}

			const closeSink = () => {
				if (useStream) {
					running.channel.detachSink(sink);
				}
			};

			try {
				let response: SessionRpcResponse;
				const shouldRefresh = command.type !== "switch_session";

				if (command.type === "switch_session") {
					const switched = await this.host.switchSession({ session: running, sessionPath: command.sessionPath });
					response = successResponse(payload.id, "switch_session", { cancelled: !switched }, running.sessionId);
				} else if (command.type === "get_branch_messages") {
					const tombstones = await this.host.getBranchTombstones(running.sessionId, {
						store,
						cwd: payload.cwd,
					});
					const messages = running.session
						.getUserMessagesForBranching()
						.filter((entry) => !isTombstonedTarget(running.sessionManager, entry.entryId, tombstones));
					response = successResponse(payload.id, "get_branch_messages", { messages }, running.sessionId);
				} else {
					const result = await handleAgentCommand(running.session, command, (message) => {
						sink.write(errorResponse(payload.id, command.type, message, running.sessionId));
					});
					response = { ...result, sessionId: running.sessionId };
				}

				sink.write(response);

				if (shouldWaitForIdle(command) && payload.stream) {
					await running.session.agent.waitForIdle();
				}

				if (shouldRefresh) {
					this.host.refreshSessionId(running, beforeId);
				}
				running.lastUsedAt = Date.now();
			} finally {
				closeSink();
			}
		});
	}
}

export function startSessionServer(config: ServerConfig, host: SessionHost): http.Server {
	const server = new SessionServer(host);

	const httpServer = http.createServer((req, res) => {
		server.handleRequest(req, res).catch((error: Error) => {
			res.statusCode = 500;
			res.end(JSON.stringify({ error: error.message }));
		});
	});

	httpServer.listen(config.port, config.host);
	return httpServer;
}
