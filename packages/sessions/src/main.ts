#!/usr/bin/env node
import { resolveServerConfig } from "./config.js";
import { SessionHost } from "./host/session-host.js";
import { startSessionServer } from "./rpc/server.js";
import { DirectorySessionStore } from "./storage/directory-store.js";
import { MemorySessionStore } from "./storage/memory-store.js";

function printHelp(): void {
	console.log(`pi-sessions

Usage:
  pi-sessions [options]

Options:
  --host <host>         Bind host (default: 127.0.0.1)
  --port <port>         Bind port (default: 4711)
  --session-dir <dir>   Session directory (directory store)
  --memory              Use in-memory store only
  --cwd <dir>           Default cwd for session operations
  --agent-dir <dir>     Agent config dir (defaults to ~/.pi/agent or PI_CODING_AGENT_DIR)
  -h, --help            Show help
`);
}

async function main(): Promise<void> {
	const { config, showHelp } = resolveServerConfig(process.argv.slice(2), process.env);
	if (showHelp) {
		printHelp();
		return;
	}

	const store =
		config.store.type === "memory"
			? new MemorySessionStore({ name: config.store.name })
			: new DirectorySessionStore({
					sessionDir: config.store.dir,
					agentDir: config.store.agentDir,
					defaultCwd: config.defaultCwd,
					name: config.store.name,
				});

	const host = new SessionHost({
		defaultStore: store,
		defaultAgentOptions: {
			agentDir: config.agentDir,
		},
		defaultCwd: config.defaultCwd,
	});

	startSessionServer(
		{
			host: config.host,
			port: config.port,
		},
		host,
	);

	console.log(`pi-sessions listening on http://${config.host}:${config.port}/rpc`);
}

main().catch((error: Error) => {
	console.error(error.message);
	process.exitCode = 1;
});
