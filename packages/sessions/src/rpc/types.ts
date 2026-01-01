import type {
	AgentSessionEvent,
	RpcCommand,
	RpcHookUIRequest,
	RpcHookUIResponse,
	RpcResponse,
	RpcSessionState,
} from "@mariozechner/pi-coding-agent";
import type { SessionInitOptions } from "../host/types.js";
import type { StoredSessionInfo, StoreSpec } from "../storage/types.js";

export type SessionHostCommand =
	| { type: "create_session"; options?: SessionInitOptions }
	| { type: "open_session"; sessionId: string }
	| { type: "open_session_by_path"; sessionPath: string }
	| { type: "list_sessions"; includeDeleted?: boolean }
	| { type: "tombstone_session"; sessionId: string; reason?: string }
	| { type: "tombstone_branch"; sessionId: string; rootEntryId: string; reason?: string }
	| { type: "get_tree"; sessionId: string; includeDeleted?: boolean }
	| {
			type: "navigate_tree";
			sessionId: string;
			targetId: string;
			summarize?: boolean;
			customInstructions?: string;
	  }
	| { type: "export_session"; sessionId: string; targetStore: StoreSpec; preserveId?: boolean };

export type SessionRpcCommand = RpcCommand | RpcHookUIResponse | SessionHostCommand;

export interface SessionRpcRequest {
	id?: string;
	sessionId?: string;
	store?: StoreSpec;
	cwd?: string;
	stream?: boolean;
	command: SessionRpcCommand;
}

export type SessionRpcResponse =
	| (RpcResponse & { sessionId?: string })
	| {
			id?: string;
			type: "response";
			command: string;
			success: true;
			data?: object;
			sessionId?: string;
	  }
	| { id?: string; type: "response"; command: string; success: false; error: string; sessionId?: string };

export type SessionRpcEvent = AgentSessionEvent & { sessionId: string };
export type SessionRpcHookRequest = RpcHookUIRequest & { sessionId: string };

export interface SessionCreateResult {
	sessionId: string;
	state: RpcSessionState;
}

export interface SessionListResult {
	sessions: StoredSessionInfo[];
}
