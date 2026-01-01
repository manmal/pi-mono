# pi-sessions

Multi-session host and JSON-RPC server for the pi agent SDK.

This package wraps `@mariozechner/pi-coding-agent` with:
- persistent multi-session management
- pluggable session stores (directory JSONL, in-memory, custom)
- a JSON-RPC-style HTTP harness with streaming NDJSON responses

## Install

```bash
npm install @mariozechner/pi-sessions
```

## CLI

Start the server:

```bash
pi-sessions --port 4711 --host 127.0.0.1 --session-dir /path/to/sessions
```

In-memory only:

```bash
pi-sessions --memory
```

Environment variables:

- `PI_SESSIONS_PORT`
- `PI_SESSIONS_HOST`
- `PI_SESSIONS_DIR`
- `PI_SESSIONS_MEMORY`
- `PI_SESSIONS_CWD`
- `PI_SESSIONS_AGENT_DIR`

## RPC (HTTP POST)

Endpoint: `POST /rpc`

Request shape:

```json
{
  "id": "req-1",
  "sessionId": "b9a4f5c2-...",
  "stream": true,
  "store": { "type": "dir", "dir": "/path/to/sessions" },
  "cwd": "/path/to/project",
  "command": { "type": "prompt", "message": "Hello" }
}
```

Streaming response: `application/x-ndjson` (one JSON object per line), including:

- the command response (`type: "response"`)
- agent events (`AgentSessionEvent` with `sessionId`)
- hook UI requests (`hook_ui_request` with `sessionId`)

Non-streaming response: `application/json` (single response object).

Example client (from this repo):

```bash
pi-sessions --memory
npx tsx test/rpc-example.ts
```

### Session commands

```json
{ "command": { "type": "create_session", "options": { "cwd": "/path" } } }
{ "command": { "type": "open_session", "sessionId": "b9a4f5c2" } }
{ "command": { "type": "list_sessions", "includeDeleted": false } }
{ "command": { "type": "tombstone_session", "sessionId": "b9a4f5c2" } }
{ "command": { "type": "tombstone_branch", "sessionId": "b9a4f5c2", "rootEntryId": "a1b2c3d4" } }
{ "command": { "type": "get_tree", "sessionId": "b9a4f5c2" } }
{ "command": { "type": "navigate_tree", "sessionId": "b9a4f5c2", "targetId": "a1b2c3d4" } }
{ "command": { "type": "export_session", "sessionId": "b9a4f5c2", "targetStore": { "type": "dir", "dir": "/other" } } }
```

All existing pi RPC commands (`prompt`, `reset`, `set_model`, etc.) are supported.

## Node SDK

```ts
import {
	DirectorySessionStore,
	JsonlSessionStore,
	SessionHost,
	startSessionServer,
} from "@mariozechner/pi-sessions";

const store = new DirectorySessionStore({ sessionDir: "/path/to/sessions" });
const host = new SessionHost({ defaultStore: store });

const session = await host.createSession({ cwd: process.cwd() });
await session.session.prompt("Hello");

startSessionServer(
	{ host: "127.0.0.1", port: 4711 },
	host,
);
```

### JSONL store

```ts
import { JsonlSessionStore } from "@mariozechner/pi-sessions";

const store = new JsonlSessionStore({ rootDir: "/path/to/workspace", logFileName: "log.jsonl" });
const session = await store.openSessionByPath("/path/to/workspace/C123/context.jsonl");
const logPath = store.getLogPathForPath("/path/to/workspace/C123/context.jsonl");
```
