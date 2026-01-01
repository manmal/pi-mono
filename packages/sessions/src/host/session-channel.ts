import * as crypto from "node:crypto";
import type { HookUIContext, RpcHookUIRequest, RpcHookUIResponse } from "@mariozechner/pi-coding-agent";

export interface SessionSink {
	write(payload: object): void;
	close(): void;
	isClosed(): boolean;
}

export class SessionChannel {
	private sessionId: string;
	private sink: SessionSink | null = null;
	private pendingHookRequests = new Map<
		string,
		{ resolve: (value: RpcHookUIResponse) => void; reject: (error: Error) => void }
	>();

	constructor(sessionId: string) {
		this.sessionId = sessionId;
	}

	setSessionId(sessionId: string): void {
		this.sessionId = sessionId;
	}

	attachSink(sink: SessionSink): void {
		this.sink = sink;
	}

	detachSink(sink: SessionSink): void {
		if (this.sink === sink) {
			this.sink = null;
		}
	}

	hasActiveSink(): boolean {
		return !!this.sink && !this.sink.isClosed();
	}

	send(payload: object): void {
		if (!this.sink || this.sink.isClosed()) {
			return;
		}
		this.sink.write({ ...payload, sessionId: this.sessionId });
	}

	handleHookResponse(response: RpcHookUIResponse): boolean {
		const pending = this.pendingHookRequests.get(response.id);
		if (!pending) {
			return false;
		}
		this.pendingHookRequests.delete(response.id);
		pending.resolve(response);
		return true;
	}

	createHookUIContext(): HookUIContext {
		return {
			select: async (title: string, options: string[]): Promise<string | undefined> => {
				const id = crypto.randomUUID();
				if (!this.hasActiveSink()) {
					throw new Error("Hook UI request requires an active stream");
				}
				return new Promise((resolve, reject) => {
					this.pendingHookRequests.set(id, {
						resolve: (response: RpcHookUIResponse) => {
							if ("cancelled" in response && response.cancelled) {
								resolve(undefined);
							} else if ("value" in response) {
								resolve(response.value);
							} else {
								resolve(undefined);
							}
						},
						reject,
					});
					this.send({ type: "hook_ui_request", id, method: "select", title, options } as RpcHookUIRequest);
				});
			},

			confirm: async (title: string, message: string): Promise<boolean> => {
				const id = crypto.randomUUID();
				if (!this.hasActiveSink()) {
					throw new Error("Hook UI request requires an active stream");
				}
				return new Promise((resolve, reject) => {
					this.pendingHookRequests.set(id, {
						resolve: (response: RpcHookUIResponse) => {
							if ("cancelled" in response && response.cancelled) {
								resolve(false);
							} else if ("confirmed" in response) {
								resolve(response.confirmed);
							} else {
								resolve(false);
							}
						},
						reject,
					});
					this.send({ type: "hook_ui_request", id, method: "confirm", title, message } as RpcHookUIRequest);
				});
			},

			input: async (title: string, placeholder?: string): Promise<string | undefined> => {
				const id = crypto.randomUUID();
				if (!this.hasActiveSink()) {
					throw new Error("Hook UI request requires an active stream");
				}
				return new Promise((resolve, reject) => {
					this.pendingHookRequests.set(id, {
						resolve: (response: RpcHookUIResponse) => {
							if ("cancelled" in response && response.cancelled) {
								resolve(undefined);
							} else if ("value" in response) {
								resolve(response.value);
							} else {
								resolve(undefined);
							}
						},
						reject,
					});
					this.send({ type: "hook_ui_request", id, method: "input", title, placeholder } as RpcHookUIRequest);
				});
			},

			notify: (message: string, type?: "info" | "warning" | "error"): void => {
				if (!this.hasActiveSink()) {
					return;
				}
				this.send({
					type: "hook_ui_request",
					id: crypto.randomUUID(),
					method: "notify",
					message,
					notifyType: type,
				} as RpcHookUIRequest);
			},

			custom: async () => {
				return undefined as never;
			},

			setEditorText: (text: string): void => {
				if (!this.hasActiveSink()) {
					return;
				}
				this.send({
					type: "hook_ui_request",
					id: crypto.randomUUID(),
					method: "set_editor_text",
					text,
				} as RpcHookUIRequest);
			},

			getEditorText: (): string => {
				return "";
			},
		};
	}
}
