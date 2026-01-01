import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DEFAULT_AGENT_DIR = join(homedir(), ".pi", "agent");

export function resolveAgentDir(explicit?: string): string {
	if (explicit) {
		return explicit;
	}
	return process.env.PI_SESSIONS_AGENT_DIR || process.env.PI_CODING_AGENT_DIR || DEFAULT_AGENT_DIR;
}

export function resolveSessionDir(cwd: string, agentDir?: string): string {
	const safePath = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
	const baseDir = resolveAgentDir(agentDir);
	const sessionDir = join(baseDir, "sessions", safePath);
	if (!existsSync(sessionDir)) {
		mkdirSync(sessionDir, { recursive: true });
	}
	return sessionDir;
}
