import type { ThinkingLevel } from "@mariozechner/pi-agent-core";
import type { Settings } from "@mariozechner/pi-coding-agent";

export interface SessionInitOptions {
	cwd?: string;
	agentDir?: string;
	model?: { provider: string; modelId: string };
	thinkingLevel?: ThinkingLevel;
	queueMode?: "all" | "one-at-a-time";
	settingsOverrides?: Partial<Settings>;
}
