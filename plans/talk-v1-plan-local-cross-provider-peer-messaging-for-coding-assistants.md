# Talk v1 Plan: Local Cross-Provider Peer Messaging for Coding Assistants

## Summary

Build `talk` as a localhost-only broker plus provider-specific adapters that let coding assistants act as peers across provider boundaries, starting with Claude Code and Codex.

The first milestone is not a general remote protocol and not a fully autonomous agent-to-agent execution system. It is a practical local interoperability layer with:

- peer discovery
- human-visible messaging
- artifact exchange (snippets, diffs, structured results)
- request/status coordination
- CLI-first operations
- a Claude Code MCP adapter
- a native Codex local adapter contract

The design should be protocol-first enough that remote or stronger-auth transports can be added later without rewriting message semantics.

## Product Goal

Enable one local coding assistant session to discover, message, and coordinate with another local assistant session even when they run in different provider ecosystems.

Initial concrete goal:

- Claude Code can see and send messages/artifacts to Codex
- Codex can see and send messages/artifacts to Claude Code
- both are treated as peers, not client/server in product semantics

## Non-Goals for v1

- multi-machine or internet transport
- untrusted peer security model
- automatic execution of received tasks without the receiving assistant surfacing/accepting them in its own UX
- deep provider-specific workflow automation beyond the minimum needed to send/receive peer interactions
- rich file sync, binary blobs, or large artifact storage

## Architecture

### 1. Core topology

Use a local daemon as the single source of truth.

Components:

1. `talk-broker`
   - Bun/TypeScript daemon bound to `127.0.0.1`
   - owns peer registry, message persistence, artifact metadata, delivery queues, liveness cleanup

2. `talk protocol`
   - provider-agnostic JSON message schema over local IPC/HTTP+JSON
   - defines peers, capabilities, threads, events, artifacts, and request/status lifecycle

3. `talk CLI`
   - inspect broker state
   - list peers
   - inspect threads
   - send messages/artifacts
   - tail events
   - run diagnostics

4. `Claude Code adapter`
   - MCP server process
   - registers Claude session as a `talk` peer
   - exposes Claude-facing tools like list peers, read inbox, send message, set summary, ack request, update status
   - polls/subscribes to broker and surfaces inbound events through MCP tools

5. `Codex adapter`
   - native local adapter contract around Codex’s runtime/tool model
   - same broker registration and event model as Claude adapter
   - implementation should not assume Codex uses MCP internally
   - adapter API must still mirror broker semantics so future providers can follow the same pattern

### 2. Why broker + adapters

This should be the canonical design, not pure MCP.

Reasoning:

- Claude can integrate naturally through MCP.
- Codex and future assistants may have different extension/tool surfaces.
- a broker gives one stable protocol and avoids forcing every provider to speak every other provider’s tool protocol directly.
- CLI observability becomes straightforward.

## Protocol Design

### 1. Peer model

Each connected assistant instance registers as a peer with:

- `peer_id`
- `provider` such as `claude-code`, `codex`
- `adapter_kind` such as `mcp`, `native-local`
- `session_label`
- `workspace_root`
- `cwd`
- `user`
- `host`
- `summary`
- `capabilities`
- `status`
- `last_seen_at`

Capabilities should be explicit, for example:

- `can_message`
- `can_send_artifact.snippet`
- `can_send_artifact.patch`
- `can_send_artifact.result`
- `can_update_status`
- `can_join_thread`

### 2. Conversation model

Model communication as threads containing events.

Core types:

- `thread`
- `event`
- `artifact`
- `delivery`
- `peer_presence`

Each thread may be:

- direct peer-to-peer
- later extensible to group threads, but group threads are out of scope for first milestone implementation

### 3. Event model

Use structured events rather than only freeform chat.

Event kinds for v1:

- `message`
- `request`
- `response`
- `status_update`
- `artifact`
- `presence`
- `system`

`request` is human-visible coordination, not a guaranteed executable RPC.

Request lifecycle states:

- `proposed`
- `seen`
- `accepted`
- `in_progress`
- `blocked`
- `completed`
- `declined`
- `cancelled`

Important rule:
The broker stores and delivers status transitions, but does not interpret them as permission to execute anything.

### 4. Artifact model

Artifacts are included in protocol messages in v1, but constrained.

Supported artifact kinds:

- `text_snippet`
- `patch_unified`
- `command_result`
- `json_result`
- `reference`

Artifact envelope fields:

- `artifact_id`
- `kind`
- `title`
- `mime_type`
- `content`
- `sha256`
- `size_bytes`
- `source_peer_id`
- `created_at`

Constraints:

- default max payload size, e.g. 128 KB per artifact
- no binary blobs in v1
- no whole-repo sync
- file references should prefer path + excerpt metadata over full file transfer when possible

### 5. Delivery semantics

Broker guarantees:

- durable local persistence before ack
- at-least-once delivery to adapters
- idempotent event IDs so adapters can safely dedupe

Adapters must:

- persist last consumed cursor
- tolerate duplicate events
- heartbeat periodically
- re-register cleanly after restart

## Broker Interfaces

Use a narrow local API, likely HTTP+JSON on localhost for simplicity, with SSE or polling for events.

Recommended broker endpoints:

- `POST /v1/peers/register`
- `POST /v1/peers/heartbeat`
- `POST /v1/peers/unregister`
- `GET /v1/peers`
- `POST /v1/threads`
- `GET /v1/threads/:id`
- `GET /v1/threads/:id/events`
- `POST /v1/events`
- `POST /v1/events/:id/ack`
- `GET /v1/inbox/:peer_id`
- `GET /v1/stream/:peer_id`
- `GET /v1/status`

If transport simplicity matters more than live push, start with polling and keep SSE as a planned enhancement. The protocol schema should not depend on the transport.

## Public APIs / Interfaces / Types

These should be stabilized early because adapters depend on them.

### 1. Broker-facing TypeScript interfaces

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
  capabilities: string[];
};

type TalkEvent = {
  eventId: string;
  threadId: string;
  kind: "message" | "request" | "response" | "status_update" | "artifact" | "presence" | "system";
  fromPeerId: string;
  toPeerId?: string;
  createdAt: string;
  body?: string;
  requestState?: "proposed" | "seen" | "accepted" | "in_progress" | "blocked" | "completed" | "declined" | "cancelled";
  artifacts?: Artifact[];
  metadata?: Record<string, string | number | boolean | null>;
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
```

### 2. Claude MCP tool surface

Plan Claude adapter tools around these operations:

- `talk_list_peers`
- `talk_get_inbox`
- `talk_open_thread`
- `talk_send_message`
- `talk_send_artifact`
- `talk_update_request_status`
- `talk_set_summary`

Do not overfit tool names to Claude-specific semantics; these are adapter operations over the same broker contract.

### 3. Codex adapter contract

Define the Codex adapter around the same broker operations:

- register session
- refresh summary
- fetch inbox/events
- send event
- acknowledge event
- update request state

The exact exposure inside Codex can evolve, but the contract must be equivalent to Claude’s adapter capabilities.

## Persistence

Use SQLite from day one.

Suggested tables:

- `peers`
- `peer_heartbeats`
- `threads`
- `events`
- `event_deliveries`
- `artifacts`

Reasons:

- local durability
- simple operational model
- good fit for localhost broker
- easy CLI inspection and debugging

Retention defaults:

- retain messages until explicit cleanup command
- mark dead peers after heartbeat timeout
- preserve thread history across adapter restarts

## CLI Scope

The CLI is a first-class surface in v1.

Commands:

- `talk status`
- `talk peers`
- `talk inbox <peer-id>`
- `talk threads`
- `talk thread <thread-id>`
- `talk send --to <peer-id> --message <text>`
- `talk send-artifact --to <peer-id> --kind <kind> --file <path>|--text <text>`
- `talk request --to <peer-id> --message <text>`
- `talk update-status --event <event-id> --state <state>`
- `talk tail --peer <peer-id>`
- `talk doctor`
- `talk kill-broker`

The CLI should be usable even before both adapters are complete, so broker bring-up and debugging are not blocked on provider integration.

## Repository Bootstrap Plan

Create a monorepo-style layout from the start:

- `apps/broker`
- `apps/cli`
- `adapters/claude-mcp`
- `adapters/codex-local`
- `packages/protocol`
- `packages/storage`
- `packages/client`
- `docs/`

Purpose of each:

- `protocol`: shared schemas, validation, event/state enums
- `storage`: SQLite schema and data access layer
- `client`: typed broker client reused by CLI and adapters

## Implementation Phases

### Phase 0: Spec and skeleton

Deliverables:

- repo scaffold
- protocol schema docs
- SQLite schema
- typed broker client interfaces
- architecture doc explaining broker + adapters

### Phase 1: Broker + CLI MVP

Deliverables:

- broker daemon
- SQLite persistence
- peer register/heartbeat/list
- thread/event creation and retrieval
- CLI commands for status, peers, send, inbox, thread inspection
- polling-based inbox retrieval

Success criteria:

- synthetic peers can exchange messages and artifacts through CLI only

### Phase 2: Claude Code adapter

Deliverables:

- MCP server adapter
- peer registration and heartbeat
- tools for listing peers, inbox, sending messages/artifacts, updating request state
- inbound event visibility inside Claude workflow

Success criteria:

- a Claude Code session can receive a request from CLI or another peer and reply through MCP tools

### Phase 3: Codex adapter

Deliverables:

- native local adapter implementation against Codex runtime/tooling
- parity with Claude adapter for core broker operations
- session registration, inbox fetch, send, status update

Success criteria:

- Codex and Claude can each send a request/artifact and receive a reply through the broker

### Phase 4: Hardening

Deliverables:

- reconnect handling
- dedupe handling
- payload size enforcement
- heartbeat expiry and dead peer cleanup
- CLI diagnostics
- documentation for adding a third provider adapter

## Testing and Validation

### Unit tests

- protocol schema validation for all event and artifact kinds
- request status transition validation
- artifact size/type enforcement
- peer registration and heartbeat expiry logic
- idempotent delivery and duplicate ack handling

### Integration tests

- broker + SQLite persistence round-trip
- CLI send/list/read workflows
- adapter reconnect after broker restart
- event replay from stored cursor
- cross-provider thread continuity with Claude adapter and mock Codex adapter
- artifact delivery with `patch_unified` and `command_result`

### End-to-end scenarios

1. Claude registers, Codex registers, both appear in `talk peers`
2. Claude sends freeform message to Codex, Codex receives it in inbox
3. Codex sends a `request` plus unified diff artifact, Claude sees both
4. Claude marks request `accepted`, later `completed`, Codex sees lifecycle updates
5. broker restarts, peers reconnect, previous thread history remains queryable
6. dead peer heartbeat expires and peer disappears from active list without deleting history

## Operational Defaults

- localhost bind only: `127.0.0.1`
- SQLite database in user home config dir
- trusted same-user model
- polling delivery acceptable initially
- optional shared secret can be reserved but not required for v1
- text/json payloads only
- direct peer-to-peer threads only in first shipped milestone

## Risks and Mitigations

### 1. Codex integration surface may differ from Claude
Mitigation:
Keep provider logic fully inside adapters and keep broker contract provider-neutral.

### 2. MCP is good for Claude but not universal
Mitigation:
Do not make MCP the system protocol. Use it only as Claude’s adapter mechanism.

### 3. Artifact payloads can balloon quickly
Mitigation:
Enforce size limits, artifact kinds, and no binary content in v1.

### 4. Users may expect full autonomous agent delegation
Mitigation:
Be explicit in docs and type names that `request` is coordination state, not execution authority.

## Documentation to produce early

- `docs/architecture.md`
- `docs/protocol.md`
- `docs/adapter-claude.md`
- `docs/adapter-codex.md`
- `docs/provider-adapter-guide.md`

## Assumptions and Defaults Chosen

- v1 is local-only and trusted-user only.
- the primary architecture is broker plus adapters, not pure MCP and not direct provider-to-provider APIs.
- implementation stack is Bun + TypeScript.
- Claude integration is through an MCP adapter.
- Codex integration is via a native local adapter contract, not assumed to be MCP.
- artifacts are supported in-band in v1, but restricted to text-based formats.
- coordination is human-visible and stateful, but not autonomous task RPC.
- CLI is a first-class product surface and should be usable independently of provider adapters.
