# Protocol

## Peer

Each peer includes:

- `peerId`
- `provider`
- `adapterKind`
- `sessionLabel`
- `workspaceRoot`
- `cwd`
- `summary`
- `roleHints`
- `capabilities`
- `status`
- `lastSeenAt`

## Thread Kinds

- `direct`
- `handoff`

## Event Kinds

- `message`
- `handoff`
- `response`
- `status_update`
- `artifact`
- `presence`
- `system`

## Artifact Kinds

- `text_snippet`
- `patch_unified`
- `command_result`
- `json_result`
- `reference`

Artifacts are text-based in v1 and capped at 128 KB by default.

## Handoff Statuses

- `proposed`
- `seen`
- `accepted`
- `in_progress`
- `blocked`
- `completed`
- `declined`
- `cancelled`

## Broker Endpoints

- `GET /v1/status`
- `POST /v1/peers/register`
- `POST /v1/peers/heartbeat`
- `POST /v1/peers/unregister`
- `GET /v1/peers`
- `GET /v1/threads`
- `POST /v1/threads`
- `GET /v1/threads/:id`
- `GET /v1/threads/:id/events`
- `POST /v1/events`
- `POST /v1/handoffs`
- `POST /v1/handoffs/:id/status`
- `GET /v1/inbox/:peerId`
- `GET /v1/stream/:peerId`
