# Talk v1 Plan: Local Cross-Provider Handoff Protocol for Coding Assistants

## Summary

Build `talk` as a localhost-only broker plus provider-specific adapters that let coding assistants coordinate as peers across provider boundaries, starting with Codex and Claude Code.

The primary v1 use case is specialization-aware handoff inside a single development workflow. Example: Codex implements application logic, packages the relevant context and artifacts, then hands off to Claude Code to build the UI on top of that logic. Claude can respond with UI code, follow-up questions, or status updates, and the thread remains shared and inspectable.

The first milestone is a practical local interoperability system, not a remote network protocol and not a fully autonomous multi-agent execution framework.

## Product Goal

Enable one local coding assistant session to:

- discover another assistant session
- understand its role/capabilities
- hand off work with enough context to continue effectively
- exchange code artifacts and structured status
- maintain a shared thread of record across providers

Initial concrete goal:

- Codex can hand logic work outputs to Claude Code for UI implementation
- Claude Code can hand UI constraints or follow-up requests back to Codex
- both operate as peers with distinct strengths, not as a fixed controller/worker hierarchy

## Core Product Framing

`talk` should be designed around cross-provider specialization.

Examples of peer roles:

- `logic`
- `ui`
- `backend`
- `infra`
- `review`
- `debug`

This is not hard routing logic in v1, but the protocol should let peers advertise role hints so users and adapters can make better handoff decisions.

## Non-Goals for v1

- multi-machine or internet transport
- untrusted peer security model
- autonomous execution authority implied by a received task
- large file transfer or repo mirroring
- workflow orchestration beyond peer messaging, handoff, and status tracking

## Architecture

### 1. Core topology

Use a local daemon as the system of record.

Components:

1. `talk-broker`
   - Bun/TypeScript daemon bound to `127.0.0.1`
   - owns peer registry, threads, events, artifact metadata, liveness, and delivery state

2. `talk protocol`
   - provider-agnostic JSON schema for peers, handoffs, messages, artifacts, and status transitions

3. `talk CLI`
   - inspect peers, threads, inboxes, handoffs, and broker health
   - send messages and artifacts
   - create explicit handoff requests

4. `Claude Code adapter`
   - MCP server adapter
   - registers Claude as a peer
   - exposes `talk` operations through Claude-facing tools
   - surfaces inbound events and handoffs to Claude

5. `Codex adapter`
   - native local adapter contract around Codex runtime/tool model
   - same broker semantics as Claude adapter
   - no assumption that Codex uses MCP internally

### 2. Why broker + adapters

This should remain the primary architecture.

Reasoning:

- Claude can integrate cleanly through MCP.
- Codex and future providers may need different adapter mechanisms.
- the broker gives one stable protocol independent of provider internals.
- cross-provider handoff history and CLI observability become straightforward.

## Primary Workflow: Codex Logic -> Claude UI Handoff

This workflow should be treated as the reference scenario for v1 design.

### Flow

1. Codex registers with role hints such as `logic` and `refactor`.
2. Claude registers with role hints such as `ui` and `ux`.
3. Codex completes backend/client logic work.
4. Codex creates a handoff event to Claude containing:
   - summary of implemented logic
   - relevant file references
   - important constraints
   - artifacts such as patch diff or code excerpts
   - expected outcome, e.g. "build React UI for these state transitions"
5. Claude receives the handoff in its inbox/thread view.
6. Claude either:
   - accepts and begins UI work
   - asks clarifying questions
   - declines or blocks
7. Claude returns:
   - status updates
   - UI patch artifacts
   - follow-up questions
   - completion summary
8. Thread remains queryable via CLI and both adapters.

### Why this matters to protocol design

The protocol must support more than chat. It needs a first-class handoff object with enough structure that a receiving assistant can continue work without excessive re-discovery.

## Protocol Design

### 1. Peer model

Each peer registers with:

- `peer_id`
- `provider`
- `adapter_kind`
- `session_label`
- `workspace_root`
- `cwd`
- `summary`
- `role_hints`
- `capabilities`
- `status`
- `last_seen_at`

New field to include early:

- `role_hints: string[]`

Example values:

- `["logic", "typescript", "backend"]`
- `["ui", "react", "design-system"]`

### 2. Thread model

Communication should be thread-based.

Thread kinds for v1:

- `direct`
- `handoff`

Use `handoff` threads when one assistant is explicitly passing work to another. This makes the Codex-to-Claude flow easy to inspect and query.

### 3. Event model

Core event kinds:

- `message`
- `handoff`
- `response`
- `status_update`
- `artifact`
- `presence`
- `system`

`handoff` is the key v1 addition beyond generic messaging.

### 4. Handoff model

A `handoff` event should include:

- `handoff_id`
- `thread_id`
- `from_peer_id`
- `to_peer_id`
- `title`
- `goal`
- `context_summary`
- `acceptance_criteria`
- `constraints`
- `suggested_role`
- `status`
- `artifacts`
- `metadata`

Handoff statuses:

- `proposed`
- `seen`
- `accepted`
- `in_progress`
- `blocked`
- `completed`
- `declined`
- `cancelled`

Important rule:
A handoff represents a structured human-visible work request, not automatic execution permission.

### 5. Artifact model

Artifacts remain supported in-band in v1.

Supported kinds:

- `text_snippet`
- `patch_unified`
- `command_result`
- `json_result`
- `reference`

For the Codex-to-Claude UI workflow, the most important artifact patterns are:

- unified diffs for logic already written
- code excerpts showing component/state interfaces
- file references pointing to touched modules
- structured acceptance criteria for the UI

### 6. Context packaging for handoff

This is a key product requirement.

A good handoff should be able to carry:

- what was changed
- what remains to do
- relevant files
- constraints and non-goals
- expected output format
- risks or caveats

This should be modeled explicitly rather than relying on one large freeform message.

Recommended v1 handoff payload fields:

- `goal`
- `context_summary`
- `files_of_interest: string[]`
- `constraints: string[]`
- `acceptance_criteria: string[]`
- `questions: string[]`
- `artifacts: Artifact[]`

## Broker Interfaces

Use a narrow local API, likely HTTP+JSON on localhost.

Recommended endpoints:

- `POST /v1/peers/register`
- `POST /v1/peers/heartbeat`
- `POST /v1/peers/unregister`
- `GET /v1/peers`
- `POST /v1/threads`
- `GET /v1/threads/:id`
- `GET /v1/threads/:id/events`
- `POST /v1/events`
- `POST /v1/handoffs`
- `POST /v1/handoffs/:id/status`
- `GET /v1/inbox/:peer_id`
- `GET /v1/stream/:peer_id`
- `GET /v1/status`

If implementation speed matters, start with polling and keep SSE optional. The protocol should not depend on transport choice.

## Public APIs / Interfaces / Types

These should stabilize early.

### 1. Core types

```ts
type ProviderId = "claude-code" | "codex" | string;

type PeerRegistration = {
  peerId: string;
  provider: ProviderId;
  adapterKind: "mcp" | "native-local" | string;
  sessionLabel: string;
  workspaceRoot?: string;
  cwd?: string;
  summary?: string;
  roleHints: string[];
  capabilities: string[];
};

type Artifact = {
  artifactId: string;
  kind: "text_snippet" | "patch_unified" | "command_result" | "json_result" | "reference";
  title?: string;
  mimeType: string;
  content: string;
  sha256: string;
  sizeBytes: number;
};

type HandoffPayload = {
  handoffId: string;
  title: string;
  goal: string;
  contextSummary: string;
  filesOfInterest?: string[];
  constraints?: string[];
  acceptanceCriteria?: string[];
  questions?: string[];
  suggestedRole?: string;
  status: "proposed" | "seen" | "accepted" | "in_progress" | "blocked" | "completed" | "declined" | "cancelled";
  artifacts?: Artifact[];
};

type TalkEvent = {
  eventId: string;
  threadId: string;
  kind: "message" | "handoff" | "response" | "status_update" | "artifact" | "presence" | "system";
  fromPeerId: string;
  toPeerId?: string;
  createdAt: string;
  body?: string;
  handoff?: HandoffPayload;
  artifacts?: Artifact[];
  metadata?: Record<string, string | number | boolean | null>;
};
```

### 2. Claude MCP tool surface

Claude adapter tools should cover:

- `talk_list_peers`
- `talk_get_inbox`
- `talk_open_thread`
- `talk_send_message`
- `talk_create_handoff`
- `talk_send_artifact`
- `talk_update_handoff_status`
- `talk_set_summary`

### 3. Codex adapter contract

Codex adapter should expose equivalent operations:

- register peer
- fetch peers
- fetch inbox/thread
- send message
- create handoff
- send artifact
- update handoff status
- refresh summary

## Persistence

Use SQLite from day one.

Suggested tables:

- `peers`
- `peer_heartbeats`
- `threads`
- `events`
- `handoffs`
- `event_deliveries`
- `artifacts`

Persistence requirements:

- thread and handoff history survives adapter restart
- handoff status transitions are queryable
- artifact metadata is durable
- inbox replay works from stored cursor

## CLI Scope

The CLI is a first-class v1 surface.

Commands:

- `talk status`
- `talk peers`
- `talk inbox <peer-id>`
- `talk threads`
- `talk thread <thread-id>`
- `talk send --to <peer-id> --message <text>`
- `talk handoff --to <peer-id> --title <title> --goal <text> --context <text>`
- `talk send-artifact --to <peer-id> --kind <kind> --file <path>|--text <text>`
- `talk handoff-status --id <handoff-id> --state <state>`
- `talk tail --peer <peer-id>`
- `talk doctor`
- `talk kill-broker`

Important UX detail:
`talk handoff` should support repeated flags for `--file`, `--constraint`, and `--acceptance` so the Codex-to-Claude workflow is easy to express.

## Repository Bootstrap Plan

Use a monorepo-style layout:

- `apps/broker`
- `apps/cli`
- `adapters/claude-mcp`
- `adapters/codex-local`
- `packages/protocol`
- `packages/storage`
- `packages/client`
- `docs/`

Package responsibilities:

- `protocol`: schemas, enums, validation
- `storage`: SQLite schema and access layer
- `client`: typed broker client
- `broker`: daemon process
- `cli`: operator/user interface
- adapters: provider-specific bridges

## Implementation Phases

### Phase 0: Spec and scaffold

Deliverables:

- repo scaffold
- protocol doc
- handoff schema
- SQLite schema
- architecture doc
- typed broker client contracts

### Phase 1: Broker + CLI MVP

Deliverables:

- broker daemon
- persistence
- peer register/heartbeat/list
- thread/event storage
- handoff creation and status updates
- CLI send/inbox/thread/handoff inspection
- polling-based delivery

Success criteria:

- two synthetic peers can exchange messages, handoffs, and artifacts through CLI only

### Phase 2: Claude Code adapter

Deliverables:

- MCP adapter
- peer registration and heartbeats
- inbox/thread access tools
- handoff creation and status update tools
- inbound event visibility inside Claude workflow

Success criteria:

- Claude can receive a handoff from CLI or another peer and respond through MCP tools

### Phase 3: Codex adapter

Deliverables:

- native local Codex adapter
- same core broker semantics as Claude adapter
- send/receive messages and handoffs
- artifact support
- status transitions

Success criteria:

- Codex can hand logic work to Claude with structured context and artifacts, and Claude can complete the UI side through the same thread

### Phase 4: Hardening

Deliverables:

- reconnect support
- duplicate delivery handling
- heartbeat expiry
- payload limits
- diagnostics
- provider adapter guide

## Testing and Validation

### Unit tests

- protocol validation for all event kinds
- handoff schema validation
- handoff status transition rules
- artifact size/type validation
- peer liveness expiry
- duplicate delivery safety

### Integration tests

- broker + SQLite persistence round-trip
- CLI handoff creation and retrieval
- handoff status updates across restarts
- event replay by cursor
- Claude adapter with mock broker
- Codex adapter with mock broker

### End-to-end scenarios

1. Codex and Claude register and appear in `talk peers`
2. Codex sends a `handoff` to Claude with:
   - logic summary
   - files of interest
   - patch artifact
   - UI acceptance criteria
3. Claude sees the handoff, marks it `accepted`, and sends follow-up question
4. Claude returns UI patch artifact and marks handoff `completed`
5. Codex opens the same thread and reviews the returned UI work
6. broker restarts and thread history remains available
7. dead peer is removed from active peers after heartbeat timeout without deleting history

## Operational Defaults

- localhost bind only
- trusted same-user model
- SQLite local persistence
- polling acceptable initially
- text/json artifacts only
- direct peer-to-peer handoff threads only in first milestone
- bounded artifact size, e.g. 128 KB default max payload

## Risks and Mitigations

### 1. Cross-provider capability mismatch
Mitigation:
Keep provider-specific behavior inside adapters and keep broker semantics generic.

### 2. Handoffs become too unstructured
Mitigation:
Make `handoff` a first-class event with explicit fields for goal, context, files, constraints, and acceptance criteria.

### 3. Artifact payloads grow too large
Mitigation:
Enforce limits and prefer file references plus excerpts over raw large content.

### 4. Users expect full autonomous delegation
Mitigation:
Document clearly that v1 handoff is structured coordination, not implicit execution authority.

## Documentation to produce early

- `docs/architecture.md`
- `docs/protocol.md`
- `docs/handoffs.md`
- `docs/adapter-claude.md`
- `docs/adapter-codex.md`
- `docs/provider-adapter-guide.md`

## Assumptions and Defaults Chosen

- v1 is localhost-only and trusted-user only.
- the primary architecture is broker plus adapters.
- Bun + TypeScript is the bootstrap stack.
- Claude integrates through MCP.
- Codex uses a native local adapter contract.
- artifacts are supported in-band in v1.
- specialization-aware handoff is a primary product use case, not a secondary example.
- the first canonical workflow is Codex logic handoff to Claude UI implementation.
- handoffs are structured and stateful, but still human-visible rather than autonomous RPC.
