import type { AgentSession, RpcCommand, RpcResponse, RpcSessionState } from "@mariozechner/pi-coding-agent";

function success<T extends RpcCommand["type"]>(id: string | undefined, command: T, data?: object | null): RpcResponse {
	if (data === undefined) {
		return { id, type: "response", command, success: true } as RpcResponse;
	}
	return { id, type: "response", command, success: true, data } as RpcResponse;
}

function error(id: string | undefined, command: string, message: string): RpcResponse {
	return { id, type: "response", command, success: false, error: message };
}

export function buildSessionState(session: AgentSession): RpcSessionState {
	return {
		model: session.model,
		thinkingLevel: session.thinkingLevel,
		isStreaming: session.isStreaming,
		isCompacting: session.isCompacting,
		queueMode: session.queueMode,
		sessionFile: session.sessionFile,
		sessionId: session.sessionId,
		autoCompactionEnabled: session.autoCompactionEnabled,
		messageCount: session.messages.length,
		queuedMessageCount: session.queuedMessageCount,
	};
}

export async function handleAgentCommand(
	session: AgentSession,
	command: RpcCommand,
	onError?: (message: string) => void,
): Promise<RpcResponse> {
	const id = command.id;

	switch (command.type) {
		// =================================================================
		// Prompting
		// =================================================================

		case "prompt": {
			session
				.prompt(command.message, {
					images: command.images,
				})
				.catch((e: Error) => {
					onError?.(e.message);
				});
			return success(id, "prompt");
		}

		case "queue_message": {
			await session.queueMessage(command.message);
			return success(id, "queue_message");
		}

		case "abort": {
			await session.abort();
			return success(id, "abort");
		}

		case "reset": {
			const cancelled = !(await session.reset());
			return success(id, "reset", { cancelled });
		}

		// =================================================================
		// State
		// =================================================================

		case "get_state": {
			const state = buildSessionState(session);
			return success(id, "get_state", state);
		}

		// =================================================================
		// Model
		// =================================================================

		case "set_model": {
			const models = await session.getAvailableModels();
			const model = models.find((m) => m.provider === command.provider && m.id === command.modelId);
			if (!model) {
				return error(id, "set_model", `Model not found: ${command.provider}/${command.modelId}`);
			}
			await session.setModel(model);
			return success(id, "set_model", model);
		}

		case "cycle_model": {
			const result = await session.cycleModel();
			return success(id, "cycle_model", result);
		}

		case "get_available_models": {
			const models = await session.getAvailableModels();
			return success(id, "get_available_models", { models });
		}

		// =================================================================
		// Thinking
		// =================================================================

		case "set_thinking_level": {
			session.setThinkingLevel(command.level);
			return success(id, "set_thinking_level");
		}

		case "cycle_thinking_level": {
			const result = session.cycleThinkingLevel();
			return success(id, "cycle_thinking_level", result ? { level: result } : null);
		}

		// =================================================================
		// Queue mode
		// =================================================================

		case "set_queue_mode": {
			session.setQueueMode(command.mode);
			return success(id, "set_queue_mode");
		}

		// =================================================================
		// Compaction
		// =================================================================

		case "compact": {
			const result = await session.compact(command.customInstructions);
			return success(id, "compact", result);
		}

		case "set_auto_compaction": {
			session.setAutoCompactionEnabled(command.enabled);
			return success(id, "set_auto_compaction");
		}

		// =================================================================
		// Retry
		// =================================================================

		case "set_auto_retry": {
			session.setAutoRetryEnabled(command.enabled);
			return success(id, "set_auto_retry");
		}

		case "abort_retry": {
			session.abortRetry();
			return success(id, "abort_retry");
		}

		// =================================================================
		// Bash
		// =================================================================

		case "bash": {
			const result = await session.executeBash(command.command);
			return success(id, "bash", result);
		}

		case "abort_bash": {
			session.abortBash();
			return success(id, "abort_bash");
		}

		// =================================================================
		// Session
		// =================================================================

		case "get_session_stats": {
			const stats = session.getSessionStats();
			return success(id, "get_session_stats", stats);
		}

		case "export_html": {
			const path = session.exportToHtml(command.outputPath);
			return success(id, "export_html", { path });
		}

		case "branch": {
			const result = await session.branch(command.entryId);
			return success(id, "branch", { text: result.selectedText, cancelled: result.cancelled });
		}

		case "get_branch_messages": {
			const messages = session.getUserMessagesForBranching();
			return success(id, "get_branch_messages", { messages });
		}

		case "get_last_assistant_text": {
			const text = session.getLastAssistantText();
			return success(id, "get_last_assistant_text", { text });
		}

		// =================================================================
		// Messages
		// =================================================================

		case "get_messages": {
			return success(id, "get_messages", { messages: session.messages });
		}

		default: {
			const unknownCommand = command as { type: string };
			return error(undefined, unknownCommand.type, `Unknown command: ${unknownCommand.type}`);
		}
	}
}
