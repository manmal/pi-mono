import { statSync } from "node:fs";
import type { SessionEntry, SessionHeader, SessionInfo } from "@mariozechner/pi-coding-agent";

function extractTextFromContent(content: unknown): string {
	if (typeof content === "string") {
		return content;
	}
	if (Array.isArray(content)) {
		const parts: string[] = [];
		for (const part of content) {
			if (
				typeof part === "object" &&
				part !== null &&
				"type" in part &&
				(part as { type?: unknown }).type === "text" &&
				"text" in part &&
				typeof (part as { text?: unknown }).text === "string"
			) {
				parts.push((part as { text: string }).text);
			}
		}
		return parts.join(" ");
	}
	return "";
}

export function buildSessionInfoFromEntries(
	header: SessionHeader,
	entries: SessionEntry[],
	filePath?: string,
): SessionInfo {
	let messageCount = 0;
	let firstMessage = "";
	const allMessages: string[] = [];

	for (const entry of entries) {
		if (entry.type !== "message") {
			continue;
		}

		messageCount += 1;
		if (entry.message.role !== "user" && entry.message.role !== "assistant") {
			continue;
		}

		const content =
			typeof entry.message === "object" && entry.message !== null && "content" in entry.message
				? (entry.message as { content?: unknown }).content
				: undefined;
		if (content === undefined) {
			continue;
		}

		const textContent = extractTextFromContent(content);
		if (!textContent) {
			continue;
		}

		allMessages.push(textContent);
		if (!firstMessage && entry.message.role === "user") {
			firstMessage = textContent;
		}
	}

	const created = new Date(header.timestamp);
	const modified = filePath ? statSync(filePath).mtime : created;

	return {
		path: filePath ?? "",
		id: header.id,
		created,
		modified,
		messageCount,
		firstMessage: firstMessage || "(no messages)",
		allMessagesText: allMessages.join(" "),
	};
}

export function buildSnapshot(header: SessionHeader, entries: SessionEntry[]): string {
	const lines = [header, ...entries].map((entry) => JSON.stringify(entry));
	return `${lines.join("\n")}\n`;
}
