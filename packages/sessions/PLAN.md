# pi-sessions (new package) — Implementation Plan

## Decisions (from WhatsApp)

- Package: new folder under `packages/` with a name that signals “SDK + session management”. Proposed: `packages/sessions` → `@mariozechner/pi-sessions`.
- RPC transport: **HTTP POST only**, but support **streaming partial responses** (no WebSockets unless we hit a hard blocker).
- RPC protocol: **reuse** existing pi RPC protocol as the core (`packages/coding-agent/docs/rpc.md`, `packages/coding-agent/src/modes/rpc/rpc-types.ts`), add **session routing + multi-session management**.
- Concurrency: **KISS** (single Node process managing multiple sessions; expected <30 concurrently).
- Deletion: **tombstone** (hide by default; keep data).
- IDs: keep **existing UUID session IDs** (from session header, `packages/coding-agent/src/core/session-manager.ts`), but allow **short/prefix IDs** for UI.
- Auth: **none** (local-only assumption).

## Goal

Create a new package that wraps the **pi Coding Agent SDK** (`packages/coding-agent/docs/sdk.md`, `packages/coding-agent/src/core/sdk.ts#createAgentSession`) with:

- a **persistent multi-session host** (create/resume/branch/reset/navigate tree)
- **pluggable session storage** (dir + JSONL, in-memory, and custom)
- a **JSON-RPC-style HTTP harness** on a configurable port, reusing the existing RPC command set and event stream semantics
- a **Node SDK** surface so other packages (notably `packages/mom/`) can switch to this package for session management + agent lifecycle.

## Non-goals (initially)

- No authentication / multi-tenant security model.
- No WebSocket transport unless we can’t support hook UI + streaming via POST.
- No attempt to redesign pi’s core session/tree semantics; we reuse what already exists in:
  - `packages/coding-agent/src/core/session-manager.ts#SessionManager`
  - `packages/coding-agent/src/core/agent-session.ts#AgentSession`
  - `packages/coding-agent/docs/session.md` (session file format)

## Key existing building blocks to reuse

- SDK entrypoint: `packages/coding-agent/src/core/sdk.ts#createAgentSession`
- Runtime: `packages/coding-agent/src/core/agent-session.ts#AgentSession` (notably `prompt`, `abort`, `reset`, `branch`, `navigateTree`, `switchSession`)
- Persistence + tree: `packages/coding-agent/src/core/session-manager.ts#SessionManager` + `SessionManager.list()` + `SessionManager.getTree()`
- RPC protocol (commands/responses/events): `packages/coding-agent/docs/rpc.md` and `packages/coding-agent/src/modes/rpc/rpc-types.ts`
- Hook UI-over-RPC pattern: `packages/coding-agent/src/modes/rpc/rpc-mode.ts#runRpcMode` (pending request map + `hook_ui_request` / `hook_ui_response`)
- “Custom JSONL persistence” inspiration: `packages/mom/src/context.ts#MomSessionManager` (single `context.jsonl` + append-only behavior)

## Package layout (proposed)

Create `packages/sessions/`:

- `packages/sessions/package.json` (name `@mariozechner/pi-sessions`, bin `pi-sessions`)
- `packages/sessions/src/index.ts` (Node SDK exports)
- `packages/sessions/src/main.ts` (CLI: start HTTP RPC server)
- `packages/sessions/src/config.ts` (config resolution: env + args; port/sessionDir/etc)
- `packages/sessions/src/host/session-host.ts` (multi-session orchestration)
- `packages/sessions/src/storage/*` (storage backends + tombstones)
- `packages/sessions/src/rpc/*` (HTTP handler, routing, streaming, type adapters)
- `packages/sessions/test/*` (vitest)

## Core concepts / data model

### Session identity

- **Canonical session ID**: session header `id` (UUID) already used by `SessionManager` (`packages/coding-agent/src/core/session-manager.ts`).
- **Short ID support**: accept an **unambiguous prefix** (e.g. first 8 chars) for UI convenience; resolve via `SessionManager.list()` (`packages/coding-agent/src/core/session-manager.ts#SessionManager.list`), error on ambiguity.
- **Message/entry IDs**: keep existing `SessionEntry.id` behavior (short ids generated inside `SessionManager`, see `packages/coding-agent/docs/session.md`).

### Session tree operations

Expose both:

- **File branching** (new session file): `packages/coding-agent/src/core/agent-session.ts#AgentSession.branch`
- **In-file navigation** (branch/resume/reset leaf inside same file): `packages/coding-agent/src/core/agent-session.ts#AgentSession.navigateTree` and `packages/coding-agent/src/core/session-manager.ts#SessionManager.branch` / `branchWithSummary` / `resetLeaf`

### Tombstones

- **Session tombstone**: stored in a store-level metadata log (append-only JSONL), used by list/resume to hide sessions.
- **Branch tombstone** (within a session tree): stored in per-session metadata (append-only JSONL) as `{ rootEntryId, deletedAt, reason? }`; tree listing and “navigate/branch from” must reject deleted subtrees by default.

## Storage layer (pluggable)

### Interface (Node SDK)

Define a `SessionStore` interface in `packages/sessions/src/storage/types.ts` that supports:

- listing sessions (with metadata like `SessionInfo` from `packages/coding-agent/src/core/session-manager.ts`)
- resolving/opening/creating an underlying persistence handle (default: `SessionManager`)
- tombstoning sessions + branches
- exporting/importing sessions across stores

### Built-in stores (initial)

1) **SessionManager JSONL directory store (default)**

- Backed by `SessionManager.create/open/list` (`packages/coding-agent/src/core/session-manager.ts#SessionManager`)
- Config: base directory (default to pi’s standard sessions dir behavior, but allow override)
- Tombstones: append-only `tombstones.jsonl` in the store directory

2) **In-memory store**

- Backed by `SessionManager.inMemory()` (`packages/coding-agent/src/core/session-manager.ts#SessionManager.inMemory`)
- No persistence; sessions vanish on server restart

3) **Custom store support (SDK only)**

- Allow consumers to pass a `SessionStore` implementation directly (no dynamic loading; just a TS object).
- Provide an adapter example that mirrors mom’s style (`packages/mom/src/context.ts#MomSessionManager`) as a reference implementation later.

### Per-session store override

- RPC + SDK “open/create session” calls accept an optional `store` spec.
- Once a session is opened/created, that session instance is pinned to its store (no mutation).
- “Export” creates a new session in a target store and returns its `sessionId` + store reference.

## Multi-session host (Node SDK)

Implement `SessionHost` in `packages/sessions/src/host/session-host.ts`:

- `createSession({ cwd, store?, agentOptions? })` → `sessionId`, initial state
- `openSession({ sessionIdOrPrefix, store?, agentOptions? })` → running session handle
- `getSession(sessionIdOrPrefix)` → running handle (or lazy-open policy)
- `listSessions({ store?, includeDeleted? })` → list of `SessionInfo` + tombstone status
- `tombstoneSession(sessionIdOrPrefix, { store? })`
- `tombstoneBranch(sessionIdOrPrefix, rootEntryId, { store? })`
- `exportSession(sessionIdOrPrefix, { toStore, format? })`

Internals:

- Maintain `Map<sessionId, RunningSession>` with `lastUsedAt` + a per-session async lock to serialize stateful operations.
- Use `createAgentSession()` (`packages/coding-agent/src/core/sdk.ts#createAgentSession`) to build the `AgentSession`, but initialize hook UI and custom tool session events using the same approach as `packages/coding-agent/src/modes/rpc/rpc-mode.ts#runRpcMode` (so headless usage works properly).

## RPC server (HTTP, POST-only, streaming)

### Transport

- Start an HTTP server on configurable port (CLI/env) via `packages/sessions/src/main.ts`.
- Single endpoint: `POST /rpc`.
- Request: JSON object (see next section).
- Response:
  - default: JSON (single object)
  - streaming mode: `application/x-ndjson` (one JSON object per line), allowing partial responses/events.

### Protocol shape (thin wrapper over existing RPC)

Reuse existing command/response/event semantics from:

- `packages/coding-agent/docs/rpc.md`
- `packages/coding-agent/src/modes/rpc/rpc-types.ts` (`RpcCommand`, `RpcResponse`, `RpcHookUIRequest`, `RpcHookUIResponse`)

Add a minimal routing wrapper (new types in `packages/sessions/src/rpc/types.ts`):

- `session`: `{ id?: string; store?: StoreSpec; cwd?: string }` (for open/create routing)
- `command`: the original `RpcCommand` object (or a small extension union for multi-session operations)
- Every emitted object includes `sessionId` so clients can multiplex responses/events.

### New RPC commands (additive)

Add a small set of session-management commands (names TBD but keep existing style):

- `create_session` (returns sessionId + state)
- `open_session` (by sessionId/prefix or by path; returns state)
- `list_sessions`
- `tombstone_session`
- `tombstone_branch`
- `get_tree` (wrap `SessionManager.getTree()` and include labels; see `packages/coding-agent/src/core/session-manager.ts`)
- `navigate_tree` (wrap `AgentSession.navigateTree()` in `packages/coding-agent/src/core/agent-session.ts`)
- `export_session` (to another store / format)

Everything else (prompting/model/thinking/compaction/retry/bash/session/messages) reuses the existing `RpcCommand` handling from `packages/coding-agent/src/modes/rpc/rpc-mode.ts`.

### Hook UI over HTTP

Mirror `packages/coding-agent/src/modes/rpc/rpc-mode.ts#createHookUIContext`:

- When a hook requires UI, emit `hook_ui_request` in the NDJSON stream.
- Client responds with a separate `POST /rpc` call carrying `hook_ui_response` + `sessionId`.
- The original prompt stream stays open while awaiting hook UI response.

## Configurability

### Process-level (server CLI/env)

- Port/host: `--port`, `--host` (defaults: `127.0.0.1`, chosen port)
- Default session store: `--session-dir` (directory store base)
- Default agent options: allow passing through selected `CreateAgentSessionOptions` fields (agentDir, models, skills/tools discovery, etc.) from `packages/coding-agent/src/core/sdk.ts`.

### Per-session (RPC + SDK)

Allow overriding, at creation/open time:

- store override
- `cwd`
- model selection (provider/modelId), thinking level
- queue mode + settings overrides (where feasible in headless mode)

Once a session is created/opened, these are fixed for that running instance; later changes happen via existing RPC commands (e.g., `set_model`, `set_thinking_level` in `packages/coding-agent/docs/rpc.md`).

## Testing strategy

- Storage + ID resolution (no LLM calls):
  - create/open/list/tombstone in default store using `SessionManager.create/open/list` (`packages/coding-agent/src/core/session-manager.ts`)
  - short-id resolution behavior (unique prefix vs ambiguous)
  - branch tombstone filtering on `get_tree`
- RPC routing + streaming (no LLM calls):
  - start server on ephemeral port, issue `create_session`, `get_state`, `list_sessions`
  - verify NDJSON framing and that responses include `sessionId`
- Integration tests that do require an API key should follow existing patterns:
  - `describe.skipIf(!API_KEY)` like `packages/coding-agent/test/agent-session-branching.test.ts`

## Milestones / work breakdown

1) **Scaffold package**
   - Add `packages/sessions/package.json`, `tsconfig.build.json`, `README.md`, `CHANGELOG.md`, `src/index.ts`, `src/main.ts`.
   - Add to root `README.md` package table.

2) **Storage layer v1**
   - Implement directory store backed by `SessionManager` (`packages/coding-agent/src/core/session-manager.ts`).
   - Add JSONL tombstone logs (append-only), inspired by `packages/mom/src/context.ts#MomSessionManager._persist`.

3) **SessionHost v1**
   - Create/open/list/tombstone/export (SDK API).
   - SessionId prefix resolution.
   - Wire to `createAgentSession` (`packages/coding-agent/src/core/sdk.ts#createAgentSession`).

4) **HTTP RPC v1**
   - `POST /rpc` with NDJSON streaming.
   - Implement session routing + new session management commands.
   - Reuse existing command handling semantics from `packages/coding-agent/src/modes/rpc/rpc-mode.ts`.

5) **Tree ops + branch tombstones**
   - `get_tree` and `navigate_tree` RPC.
   - `tombstone_branch` behavior + filtering in tree listing.

6) **Docs + examples**
   - Document wire protocol, how to consume streaming responses, and how to embed via Node SDK.
   - Add a minimal client example (Node) next to `packages/coding-agent/test/rpc-example.ts` patterns.

7) **Mom migration (follow-up PR)**
   - Replace `packages/mom/src/context.ts#MomSessionManager` usage with a `SessionStore` impl from `@mariozechner/pi-sessions` (remove `as any` casts in `packages/mom/src/agent.ts`).

