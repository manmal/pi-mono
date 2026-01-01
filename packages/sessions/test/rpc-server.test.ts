import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import { type AssistantMessage, type AssistantMessageEvent, EventStream, type Model } from "@mariozechner/pi-ai";
import type { HookFactory } from "@mariozechner/pi-coding-agent";
import { MemorySessionStore, SessionHost, startSessionServer } from "../src/index.js";
import type {
	SessionRpcEvent,
	SessionRpcHookRequest,
	SessionRpcRequest,
	SessionRpcResponse,
} from "../src/rpc/types.js";

async function postRpc(endpoint: string, payload: SessionRpcRequest): Promise<SessionRpcResponse> {
	const response = await fetch(endpoint, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(payload),
	});
	assert.equal(response.ok, true);
	return (await response.json()) as SessionRpcResponse;
}

async function postRpcStream(endpoint: string, payload: SessionRpcRequest): Promise<SessionRpcResponse[]> {
	const response = await fetch(endpoint, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ ...payload, stream: true }),
	});
	assert.equal(response.ok, true);
	const text = await response.text();
	const lines = text.trim().split("\n").filter(Boolean);
	return lines.map((line) => JSON.parse(line) as SessionRpcResponse);
}

function createUsage() {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

class MockAssistantStream extends EventStream<AssistantMessageEvent, AssistantMessage> {
	constructor() {
		super(
			(event) => event.type === "done" || event.type === "error",
			(event) => {
				if (event.type === "done") return event.message;
				if (event.type === "error") return event.error;
				throw new Error("Unexpected event type");
			},
		);
	}
}

function createModel(): Model<"openai-responses"> {
	return {
		id: "mock",
		name: "mock",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://example.invalid",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 8192,
		maxTokens: 2048,
	};
}

function createAssistantMessage(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-responses",
		provider: "openai",
		model: "mock",
		usage: createUsage(),
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

async function postRpcStreamWithHookUi(
	endpoint: string,
	payload: SessionRpcRequest,
	onEvent: (event: SessionRpcResponse | SessionRpcEvent | SessionRpcHookRequest) => void | Promise<void>,
): Promise<Array<SessionRpcResponse | SessionRpcEvent | SessionRpcHookRequest>> {
	const response = await fetch(endpoint, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ ...payload, stream: true }),
	});
	assert.equal(response.ok, true);
	const reader = response.body?.getReader();
	assert.ok(reader);
	const decoder = new TextDecoder();
	let buffer = "";
	const events: Array<SessionRpcResponse | SessionRpcEvent | SessionRpcHookRequest> = [];

	while (true) {
		const { value, done } = await reader.read();
		if (done) {
			break;
		}
		buffer += decoder.decode(value, { stream: true });
		const lines = buffer.split("\n");
		buffer = lines.pop() ?? "";
		for (const line of lines) {
			if (!line.trim()) {
				continue;
			}
			const event = JSON.parse(line) as SessionRpcResponse | SessionRpcEvent | SessionRpcHookRequest;
			events.push(event);
			await onEvent(event);
		}
	}

	const tail = buffer.trim();
	if (tail) {
		const event = JSON.parse(tail) as SessionRpcResponse | SessionRpcEvent | SessionRpcHookRequest;
		events.push(event);
		await onEvent(event);
	}

	return events;
}

test("RPC create_session and get_state", async (t) => {
	const store = new MemorySessionStore({ name: "rpc-test" });
	const host = new SessionHost({ defaultStore: store });
	const server = startSessionServer({ host: "127.0.0.1", port: 0 }, host);
	t.after(() => server.close());
	await once(server, "listening");

	const { port } = server.address() as AddressInfo;
	const endpoint = `http://127.0.0.1:${port}/rpc`;

	const createResponse = await postRpc(endpoint, {
		command: { type: "create_session", options: { cwd: process.cwd() } },
	});
	assert.equal("success" in createResponse && createResponse.success, true);

	const sessionId =
		"sessionId" in createResponse && typeof createResponse.sessionId === "string"
			? createResponse.sessionId
			: "data" in createResponse && createResponse.data && "sessionId" in createResponse.data
				? (createResponse.data as { sessionId: string }).sessionId
				: null;
	assert.ok(sessionId);

	const stateResponse = await postRpc(endpoint, {
		sessionId,
		command: { type: "get_state" },
	});
	assert.equal("success" in stateResponse && stateResponse.success, true);
});

test("RPC streaming returns NDJSON with sessionId", async (t) => {
	const store = new MemorySessionStore({ name: "rpc-stream" });
	const host = new SessionHost({ defaultStore: store });
	const server = startSessionServer({ host: "127.0.0.1", port: 0 }, host);
	t.after(() => server.close());
	await once(server, "listening");

	const { port } = server.address() as AddressInfo;
	const endpoint = `http://127.0.0.1:${port}/rpc`;

	const createResponse = await postRpc(endpoint, {
		command: { type: "create_session", options: { cwd: process.cwd() } },
	});
	const sessionId =
		"sessionId" in createResponse && typeof createResponse.sessionId === "string"
			? createResponse.sessionId
			: "data" in createResponse && createResponse.data && "sessionId" in createResponse.data
				? (createResponse.data as { sessionId: string }).sessionId
				: null;
	assert.ok(sessionId);

	const events = await postRpcStream(endpoint, {
		sessionId,
		command: { type: "get_state" },
	});
	assert.ok(events.length > 0);
	const responseEvent = events.find((event) => "type" in event && event.type === "response");
	assert.ok(responseEvent);
	assert.equal("sessionId" in responseEvent ? responseEvent.sessionId : null, sessionId);
});

test("RPC streaming handles hook UI during prompt", async (t) => {
	const store = new MemorySessionStore({ name: "rpc-stream-ui" });
	const model = createModel();
	const streamFn: StreamFn = () => {
		const stream = new MockAssistantStream();
		queueMicrotask(() => {
			stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
		});
		return stream;
	};
	const hookFactory: HookFactory = (pi) => {
		pi.on("before_agent_start", async (_event, ctx) => {
			ctx.ui.notify("Test notify", "info");
			ctx.ui.setEditorText("prefill");
			const selected = await ctx.ui.select("Test select", ["alpha", "beta"]);
			const input = await ctx.ui.input("Test input", "Type here");
			const confirmed = await ctx.ui.confirm("Test confirm", "Continue?");
			return {
				message: {
					customType: "ui-test",
					content: `select:${selected ?? ""};input:${input ?? ""};confirmed:${confirmed}`,
					display: false,
				},
			};
		});
	};
	const host = new SessionHost({
		defaultStore: store,
		defaultAgentOptions: {
			model,
			streamFn,
			getApiKey: () => "test",
			hooks: [{ path: "inline:ui-test", factory: hookFactory }],
		},
	});
	const server = startSessionServer({ host: "127.0.0.1", port: 0 }, host);
	t.after(() => server.close());
	await once(server, "listening");

	const { port } = server.address() as AddressInfo;
	const endpoint = `http://127.0.0.1:${port}/rpc`;

	const createResponse = await postRpc(endpoint, {
		command: { type: "create_session", options: { cwd: process.cwd() } },
	});
	const sessionId =
		"sessionId" in createResponse && typeof createResponse.sessionId === "string"
			? createResponse.sessionId
			: "data" in createResponse && createResponse.data && "sessionId" in createResponse.data
				? (createResponse.data as { sessionId: string }).sessionId
				: null;
	assert.ok(sessionId);

	const hookRequests: SessionRpcHookRequest[] = [];
	const handledHookIds = new Set<string>();

	const events = await postRpcStreamWithHookUi(
		endpoint,
		{
			sessionId,
			command: { type: "prompt", message: "Hello hooks" },
		},
		async (event) => {
			if ("type" in event && event.type === "hook_ui_request") {
				hookRequests.push(event);
				if (handledHookIds.has(event.id)) {
					return;
				}
				handledHookIds.add(event.id);
				switch (event.method) {
					case "input":
						await postRpc(endpoint, {
							sessionId,
							command: { type: "hook_ui_response", id: event.id, value: "input-value" },
						});
						break;
					case "confirm":
						await postRpc(endpoint, {
							sessionId,
							command: { type: "hook_ui_response", id: event.id, confirmed: true },
						});
						break;
					case "select":
						await postRpc(endpoint, {
							sessionId,
							command: { type: "hook_ui_response", id: event.id, value: "alpha" },
						});
						break;
					default:
						break;
				}
			}
		},
	);

	const promptResponse = events.find(
		(event): event is SessionRpcResponse =>
			"type" in event && event.type === "response" && "command" in event && event.command === "prompt",
	);
	assert.ok(promptResponse && "success" in promptResponse && promptResponse.success);
	assert.ok(hookRequests.some((request) => request.method === "input"));
	assert.ok(hookRequests.some((request) => request.method === "confirm"));
	assert.ok(hookRequests.some((request) => request.method === "select"));
	assert.ok(hookRequests.some((request) => request.method === "notify"));
	assert.ok(hookRequests.some((request) => request.method === "set_editor_text"));
});
