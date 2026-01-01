import type { StoreSpec } from "./storage/types.js";

export interface ServerConfig {
	host: string;
	port: number;
	store: StoreSpec;
	defaultCwd: string;
	agentDir?: string;
}

export interface ParsedArgs {
	config: ServerConfig;
	showHelp: boolean;
}

function parseBoolean(value: string | undefined): boolean {
	if (!value) return false;
	return value === "1" || value.toLowerCase() === "true" || value.toLowerCase() === "yes";
}

export function resolveServerConfig(args: string[], env: NodeJS.ProcessEnv): ParsedArgs {
	let host = env.PI_SESSIONS_HOST ?? "127.0.0.1";
	let port = env.PI_SESSIONS_PORT ? Number(env.PI_SESSIONS_PORT) : 4711;
	let sessionDir = env.PI_SESSIONS_DIR;
	let memory = parseBoolean(env.PI_SESSIONS_MEMORY);
	let defaultCwd = env.PI_SESSIONS_CWD ?? process.cwd();
	let agentDir = env.PI_SESSIONS_AGENT_DIR;
	let showHelp = false;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--help" || arg === "-h") {
			showHelp = true;
			continue;
		}
		if (arg === "--host" && args[i + 1]) {
			host = args[i + 1];
			i += 1;
			continue;
		}
		if (arg === "--port" && args[i + 1]) {
			port = Number(args[i + 1]);
			i += 1;
			continue;
		}
		if (arg === "--session-dir" && args[i + 1]) {
			sessionDir = args[i + 1];
			i += 1;
			continue;
		}
		if (arg === "--memory") {
			memory = true;
			continue;
		}
		if (arg === "--cwd" && args[i + 1]) {
			defaultCwd = args[i + 1];
			i += 1;
			continue;
		}
		if (arg === "--agent-dir" && args[i + 1]) {
			agentDir = args[i + 1];
			i += 1;
		}
	}

	const store: StoreSpec = memory ? { type: "memory" } : { type: "dir", dir: sessionDir, agentDir };

	return {
		showHelp,
		config: {
			host,
			port,
			store,
			defaultCwd,
			agentDir,
		},
	};
}
