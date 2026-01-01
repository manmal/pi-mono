import { createInterface } from "node:readline";
import type { SessionRpcRequest, SessionRpcResponse } from "../src/rpc/types.js";

const endpoint = process.env.PI_SESSIONS_RPC ?? "http://127.0.0.1:4711/rpc";

type MessageUpdateEvent = {
	type: "message_update";
	assistantMessageEvent: { type: "text_delta" | "thinking_delta"; delta: string };
};

type ResponseEvent = {
	type: "response";
	command: string;
	success: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isMessageUpdate(value: unknown): value is MessageUpdateEvent {
	if (!isRecord(value) || value.type !== "message_update") {
		return false;
	}
	const assistantMessageEvent = value.assistantMessageEvent;
	if (!isRecord(assistantMessageEvent)) {
		return false;
	}
	const eventType = assistantMessageEvent.type;
	return (
		(eventType === "text_delta" || eventType === "thinking_delta") && typeof assistantMessageEvent.delta === "string"
	);
}

function isResponseEvent(value: unknown): value is ResponseEvent {
	if (!isRecord(value) || value.type !== "response") {
		return false;
	}
	return typeof value.command === "string" && typeof value.success === "boolean";
}

function hasSessionId(value: unknown): value is { sessionId: string } {
	return isRecord(value) && typeof value.sessionId === "string";
}

function extractSessionId(response: SessionRpcResponse): string {
	if ("success" in response && response.success) {
		if ("sessionId" in response && typeof response.sessionId === "string") {
			return response.sessionId;
		}
		if ("data" in response && hasSessionId(response.data)) {
			return response.data.sessionId;
		}
	}
	const message =
		"error" in response && typeof response.error === "string" ? response.error : "Failed to create session";
	throw new Error(message);
}

async function sendRpc(request: SessionRpcRequest): Promise<SessionRpcResponse> {
	const response = await fetch(endpoint, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(request),
	});
	if (!response.ok) {
		throw new Error(`HTTP ${response.status}: ${await response.text()}`);
	}
	return (await response.json()) as SessionRpcResponse;
}

function flushNdjson(buffer: string, onMessage: (payload: unknown) => void): string {
	let nextBreak = buffer.indexOf("\n");
	while (nextBreak >= 0) {
		const line = buffer.slice(0, nextBreak).trim();
		buffer = buffer.slice(nextBreak + 1);
		if (line) {
			try {
				onMessage(JSON.parse(line));
			} catch (error) {
				console.error("Failed to parse NDJSON line:", error);
			}
		}
		nextBreak = buffer.indexOf("\n");
	}
	return buffer;
}

async function streamRpc(request: SessionRpcRequest, onMessage: (payload: unknown) => void): Promise<void> {
	const response = await fetch(endpoint, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ ...request, stream: true }),
	});
	if (!response.ok) {
		throw new Error(`HTTP ${response.status}: ${await response.text()}`);
	}
	if (!response.body) {
		throw new Error("Response body missing");
	}
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	while (true) {
		const { value, done } = await reader.read();
		if (done) {
			break;
		}
		buffer += decoder.decode(value, { stream: true });
		buffer = flushNdjson(buffer, onMessage);
	}
	buffer += decoder.decode();
	flushNdjson(buffer, onMessage);
}

async function main(): Promise<void> {
	const createResponse = await sendRpc({
		command: {
			type: "create_session",
			options: { cwd: process.cwd() },
		},
	});
	const sessionId = extractSessionId(createResponse);
	console.log(`Session ${sessionId}`);
	console.log("Interactive RPC example. Type 'exit' to quit.\n");

	const rl = createInterface({
		input: process.stdin,
		output: process.stdout,
		terminal: true,
	});

	let busy = false;
	const prompt = () => {
		if (!busy) {
			process.stdout.write("You: ");
		}
	};

	rl.on("line", async (line) => {
		if (busy) {
			return;
		}
		if (line.trim() === "exit") {
			rl.close();
			return;
		}
		busy = true;
		try {
			await streamRpc(
				{
					sessionId,
					command: { type: "prompt", message: line },
				},
				(payload) => {
					if (isMessageUpdate(payload)) {
						process.stdout.write(payload.assistantMessageEvent.delta);
						return;
					}
					if (isResponseEvent(payload) && payload.command === "prompt") {
						return;
					}
					console.log(`\n${JSON.stringify(payload)}`);
				},
			);
		} finally {
			busy = false;
			process.stdout.write("\n");
			prompt();
		}
	});

	rl.on("SIGINT", () => {
		if (busy) {
			process.stdout.write("\n[Aborting...]\n");
			sendRpc({ sessionId, command: { type: "abort" } }).catch(() => undefined);
			return;
		}
		rl.close();
	});

	rl.on("close", () => {
		process.exit(0);
	});

	prompt();
}

main().catch((error: Error) => {
	console.error(error.message);
	process.exitCode = 1;
});
