import type { AgentSession, CreateAgentSessionOptions } from "@mariozechner/pi-coding-agent";
import { createAgentSession, type SessionManager } from "@mariozechner/pi-coding-agent";
import type { SessionStore, StoredSessionInfo, StoreSpec } from "../storage/types.js";
import { SessionChannel } from "./session-channel.js";
import type { SessionInitOptions } from "./types.js";

export interface SessionHostOptions {
	defaultStore: SessionStore;
	stores?: SessionStore[];
	defaultAgentOptions?: CreateAgentSessionOptions;
	defaultCwd?: string;
}

export interface SessionCreateOptions {
	cwd?: string;
	store?: SessionStore;
	initOptions?: SessionInitOptions;
	agentOptions?: CreateAgentSessionOptions;
}

export interface SessionOpenOptions {
	sessionIdOrPrefix: string;
	store?: SessionStore;
	cwd?: string;
	includeDeleted?: boolean;
	agentOptions?: CreateAgentSessionOptions;
}

export interface SessionSwitchOptions {
	session: RunningSession;
	sessionPath: string;
}

export interface SessionExportOptions {
	sessionIdOrPrefix: string;
	sourceStore?: SessionStore;
	targetStore: SessionStore;
	preserveId?: boolean;
	cwd?: string;
}

export interface RunningSession {
	sessionId: string;
	store: SessionStore;
	sessionManager: SessionManager;
	session: AgentSession;
	channel: SessionChannel;
	lock: SessionLock;
	lastUsedAt: number;
}

class SessionLock {
	private chain = Promise.resolve();

	run<T>(fn: () => Promise<T>): Promise<T> {
		const next = this.chain.then(fn, fn);
		this.chain = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}
}

function mergeAgentOptions(
	base: CreateAgentSessionOptions | undefined,
	override: CreateAgentSessionOptions | undefined,
): CreateAgentSessionOptions {
	return {
		...(base ?? {}),
		...(override ?? {}),
	};
}

export class SessionHost {
	private defaultStore: SessionStore;
	private stores = new Map<string, SessionStore>();
	private sessions = new Map<string, RunningSession>();
	private defaultAgentOptions?: CreateAgentSessionOptions;
	private defaultCwd: string;

	constructor(options: SessionHostOptions) {
		this.defaultStore = options.defaultStore;
		this.defaultAgentOptions = options.defaultAgentOptions;
		this.defaultCwd = options.defaultCwd ?? process.cwd();
		this.registerStore(options.defaultStore);
		for (const store of options.stores ?? []) {
			this.registerStore(store);
		}
	}

	registerStore(store: SessionStore): void {
		this.stores.set(store.key, store);
	}

	getStore(spec?: StoreSpec): SessionStore {
		if (!spec) {
			return this.defaultStore;
		}
		const key =
			spec.type === "dir"
				? (spec.name ?? (spec.dir ? `dir:${spec.dir}` : `dir:${spec.agentDir ?? "default"}`))
				: (spec.name ?? "memory:default");
		const existing = this.stores.get(key);
		if (existing) {
			return existing;
		}
		throw new Error(`Store not registered: ${key}`);
	}

	async createSession(options: SessionCreateOptions = {}): Promise<RunningSession> {
		const store = options.store ?? this.defaultStore;
		const agentOptions = mergeAgentOptions(this.defaultAgentOptions, options.agentOptions);
		const cwd = options.initOptions?.cwd ?? agentOptions.cwd ?? options.cwd ?? this.defaultCwd;
		const sessionManager = await store.createSession(cwd);
		const session = await this.createAgentSession(sessionManager, options.initOptions, agentOptions);
		return this.registerSession(store, sessionManager, session);
	}

	async openSession(options: SessionOpenOptions): Promise<RunningSession> {
		const store = options.store ?? this.defaultStore;
		const running = this.resolveRunningSession(options.sessionIdOrPrefix, store);
		if (running) {
			return running;
		}
		const sessionManager = await store.openSession({
			sessionIdOrPrefix: options.sessionIdOrPrefix,
			cwd: options.cwd,
			includeDeleted: options.includeDeleted,
		});
		const agentOptions = mergeAgentOptions(this.defaultAgentOptions, options.agentOptions);
		const session = await this.createAgentSession(sessionManager, undefined, agentOptions);
		return this.registerSession(store, sessionManager, session);
	}

	async openSessionByPath(sessionPath: string, store?: SessionStore): Promise<RunningSession> {
		const resolvedStore = store ?? this.defaultStore;
		if (!resolvedStore.openSessionByPath) {
			throw new Error("Store does not support openSessionByPath");
		}
		const sessionManager = await resolvedStore.openSessionByPath(sessionPath);
		const session = await this.createAgentSession(sessionManager, undefined, this.defaultAgentOptions);
		return this.registerSession(resolvedStore, sessionManager, session);
	}

	async listSessions(
		options: { store?: SessionStore; cwd?: string; includeDeleted?: boolean } = {},
	): Promise<StoredSessionInfo[]> {
		const store = options.store ?? this.defaultStore;
		return store.listSessions({ cwd: options.cwd, includeDeleted: options.includeDeleted });
	}

	async exportSession(options: SessionExportOptions): Promise<StoredSessionInfo> {
		const sourceStore = options.sourceStore ?? this.defaultStore;
		const targetStore = options.targetStore;
		if (!targetStore.supportsImport) {
			throw new Error("Target store does not support import");
		}
		const resolved = await sourceStore.resolveSessionId(options.sessionIdOrPrefix, {
			cwd: options.cwd,
			includeDeleted: true,
		});
		if (!resolved) {
			throw new Error(`Session not found: ${options.sessionIdOrPrefix}`);
		}
		const snapshot = await sourceStore.readSnapshot(resolved.id, { cwd: options.cwd });
		return targetStore.writeSnapshot(snapshot, {
			cwd: options.cwd ?? snapshot.header.cwd,
			preserveId: options.preserveId,
		});
	}

	async switchSession(options: SessionSwitchOptions): Promise<boolean> {
		const beforeId = options.session.sessionId;
		const cancelled = !(await options.session.session.switchSession(options.sessionPath));
		this.refreshSessionId(options.session, beforeId);
		return !cancelled;
	}

	async tombstoneSession(
		sessionIdOrPrefix: string,
		options: { store?: SessionStore; cwd?: string; reason?: string } = {},
	): Promise<void> {
		const store = options.store ?? this.defaultStore;
		const resolved = await store.resolveSessionId(sessionIdOrPrefix, { cwd: options.cwd, includeDeleted: true });
		if (!resolved) {
			throw new Error(`Session not found: ${sessionIdOrPrefix}`);
		}
		await store.tombstoneSession(resolved.id, { cwd: options.cwd, reason: options.reason });
		const running = this.resolveRunningSession(resolved.id, store);
		if (running) {
			running.session.dispose();
			this.sessions.delete(running.sessionId);
		}
	}

	async tombstoneBranch(
		sessionIdOrPrefix: string,
		rootEntryId: string,
		options: { store?: SessionStore; cwd?: string; reason?: string } = {},
	): Promise<void> {
		const store = options.store ?? this.defaultStore;
		const resolved = await store.resolveSessionId(sessionIdOrPrefix, { cwd: options.cwd, includeDeleted: true });
		if (!resolved) {
			throw new Error(`Session not found: ${sessionIdOrPrefix}`);
		}
		await store.tombstoneBranch(resolved.id, rootEntryId, { cwd: options.cwd, reason: options.reason });
	}

	async getBranchTombstones(
		sessionIdOrPrefix: string,
		options: { store?: SessionStore; cwd?: string } = {},
	): Promise<Set<string>> {
		const store = options.store ?? this.defaultStore;
		const resolved = await store.resolveSessionId(sessionIdOrPrefix, { cwd: options.cwd, includeDeleted: true });
		if (!resolved) {
			throw new Error(`Session not found: ${sessionIdOrPrefix}`);
		}
		const tombstones = await store.getBranchTombstones(resolved.id, { cwd: options.cwd });
		return new Set(tombstones.map((entry) => entry.rootEntryId));
	}

	resolveRunningSession(sessionIdOrPrefix: string, store?: SessionStore): RunningSession | null {
		let matches = Array.from(this.sessions.values()).filter((session) =>
			session.sessionId.startsWith(sessionIdOrPrefix),
		);
		if (store) {
			matches = matches.filter((session) => session.store.key === store.key);
		}
		if (matches.length === 0) {
			return null;
		}
		if (matches.length > 1) {
			throw new Error(`Session id prefix is ambiguous: ${sessionIdOrPrefix}`);
		}
		const match = matches[0];
		return match;
	}

	refreshSessionId(session: RunningSession, previousId: string): void {
		const nextId = session.session.sessionId;
		if (nextId === previousId) {
			return;
		}
		if (this.sessions.has(nextId)) {
			throw new Error(`Session id conflict: ${nextId} already active`);
		}
		this.sessions.delete(previousId);
		this.sessions.set(nextId, session);
		session.sessionId = nextId;
		session.channel.setSessionId(nextId);
		session.store.handleSessionIdChange?.(previousId, nextId, session.sessionManager);
	}

	private async createAgentSession(
		sessionManager: SessionManager,
		initOptions: SessionInitOptions | undefined,
		agentOptions: CreateAgentSessionOptions | undefined,
	): Promise<AgentSession> {
		const merged = mergeAgentOptions(this.defaultAgentOptions, agentOptions);
		const cwd = initOptions?.cwd ?? merged.cwd ?? sessionManager.getCwd();
		const agentDir = initOptions?.agentDir ?? merged.agentDir;

		const { session } = await createAgentSession({
			...merged,
			cwd,
			agentDir,
			sessionManager,
		});

		if (initOptions?.settingsOverrides) {
			session.settingsManager.applyOverrides(initOptions.settingsOverrides);
		}

		if (initOptions?.model) {
			const models = await session.getAvailableModels();
			const match = models.find(
				(model) => model.provider === initOptions.model!.provider && model.id === initOptions.model!.modelId,
			);
			if (!match) {
				throw new Error(`Model not found: ${initOptions.model.provider}/${initOptions.model.modelId}`);
			}
			await session.setModel(match);
		}

		if (initOptions?.thinkingLevel) {
			session.setThinkingLevel(initOptions.thinkingLevel);
		}

		if (initOptions?.queueMode) {
			session.setQueueMode(initOptions.queueMode);
		}

		return session;
	}

	private registerSession(store: SessionStore, sessionManager: SessionManager, session: AgentSession): RunningSession {
		const sessionId = session.sessionId;
		const channel = new SessionChannel(sessionId);
		const running: RunningSession = {
			sessionId,
			store,
			sessionManager,
			session,
			channel,
			lock: new SessionLock(),
			lastUsedAt: Date.now(),
		};
		this.sessions.set(sessionId, running);
		this.initializeSessionRuntime(running);
		return running;
	}

	private initializeSessionRuntime(running: RunningSession): void {
		const session = running.session;
		const hookRunner = session.hookRunner;

		if (hookRunner) {
			hookRunner.initialize({
				getModel: () => session.agent.state.model,
				sendMessageHandler: (message, triggerTurn) => {
					session.sendHookMessage(message, triggerTurn).catch((error: Error) => {
						running.channel.send({
							type: "hook_error",
							hookPath: "(internal)",
							event: "hook_send",
							error: error.message,
						});
					});
				},
				appendEntryHandler: (customType, data) => {
					session.sessionManager.appendCustomEntry(customType, data);
				},
				uiContext: running.channel.createHookUIContext(),
				hasUI: false,
			});
			hookRunner.onError((err) => {
				running.channel.send({
					type: "hook_error",
					hookPath: err.hookPath,
					event: err.event,
					error: err.error,
				});
			});
			Promise.resolve(hookRunner.emit({ type: "session_start" })).catch((error: Error) => {
				running.channel.send({
					type: "hook_error",
					hookPath: "(internal)",
					event: "session_start",
					error: error.message,
				});
			});
		}

		for (const { tool } of session.customTools) {
			if (!tool.onSession) {
				continue;
			}
			Promise.resolve(
				tool.onSession(
					{
						previousSessionFile: undefined,
						reason: "start",
					},
					{
						sessionManager: session.sessionManager,
						modelRegistry: session.modelRegistry,
						model: session.model,
					},
				),
			).catch(() => {
				return;
			});
		}

		session.subscribe((event) => {
			running.channel.send(event);
		});
	}
}
