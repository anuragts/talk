# talk

`talk` is a localhost broker and adapter toolkit for cross-provider coding assistant handoffs.

It also includes `talk team`, a config-driven multi-agent orchestrator that can launch hidden Codex and Claude workers behind one terminal UI.

Current reference workflow:

- Codex writes logic
- Claude Code writes UI
- both exchange structured handoffs, messages, and artifacts through one local protocol

## What is implemented

- broker daemon on `127.0.0.1`
- SQLite persistence for peers, threads, events, handoffs, and artifacts
- CLI for broker inspection and manual interaction
- Claude Code MCP adapter
- Codex local adapter shim

## Repository layout

- `apps/broker`: HTTP broker backed by SQLite
- `apps/cli`: CLI for peers, threads, inboxes, handoffs, and artifacts
- `apps/codextalk`: Codex wrapper that configures `talk` MCP and prints inbound events
- `apps/team-ui`: full-screen multi-agent orchestrator UI for `talk team`
- `adapters/claude-mcp`: Claude Code MCP adapter
- `adapters/codex-mcp`: Codex MCP adapter
- `adapters/codex-local`: Codex local adapter shim
- `adapters/peer-mcp`: shared MCP server with polling + notifications
- `packages/protocol`: shared protocol types and validation helpers
- `packages/storage`: SQLite persistence layer
- `packages/client`: typed broker client
- `packages/team-config`: `talk-config.json` and `AGENTS.md` loading/normalization
- `packages/orchestrator`: leader planning, routing, and serialized execution runtime
- `packages/worker-adapters`: hidden Codex/Claude subprocess adapters
- `packages/run-store`: local run and transcript persistence under `.talk-team/`

## Requirements

- Bun `1.2+`

## Install

```bash
bun install
```

## Run the broker

Start the local broker:

```bash
bun run broker
```

Optional overrides:

```bash
TALK_PORT=7899 TALK_DB=/tmp/talk.db bun run broker
```

Broker defaults:

- host: `127.0.0.1`
- port: `7899`
- db: `~/.talk.db`

You can override them with environment variables:

```bash
TALK_HOST=127.0.0.1 TALK_PORT=9000 TALK_DB=/tmp/talk.db bun run broker
```

## Use the CLI

Check broker health:

```bash
bun run cli status
```

List peers:

```bash
bun run cli peers
```

List threads:

```bash
bun run cli threads
```

Inspect one thread:

```bash
bun run cli thread <thread-id>
```

Inspect one inbox:

```bash
bun run cli inbox <peer-id>
```

Tail inbox events:

```bash
bun run cli tail --peer <peer-id>
```

Launch the team orchestrator UI:

```bash
bun run team
```

Create a starter config:

```bash
bun run team init
```

Validate the discovered config:

```bash
bun run team validate-config
```

Run environment checks:

```bash
bun run team doctor
```

You can also reach the same entrypoint through the main CLI:

```bash
bun run cli team
```

## Team Orchestrator

`talk team` is the new top-level multi-agent mode. It reads `talk-config.json` from the current project, optionally reads `AGENTS.md`, starts or connects to the broker, registers configured team members as local peers, and lets the configured leader plan and route work to hidden provider workers.

Typical flow:

1. Create `talk-config.json`
2. Run `bun run team`
3. Enter a goal like `Create a Python project with tests`
4. The leader plans, assigns work, runs workers, and writes a transcript under `.talk-team/transcripts/`

Starter `talk-config.json`:

```json
{
  "version": 1,
  "leader": "tech-lead",
  "team": [
    {
      "name": "tech-lead",
      "provider": "codex",
      "model": "gpt-5.4-high",
      "role": "leader",
      "summary": "Plans, routes, validates, and synthesizes final output."
    },
    {
      "name": "ui-specialist",
      "provider": "claude-code",
      "model": "sonnet-4.6",
      "role": "ui"
    },
    {
      "name": "logic-specialist",
      "provider": "codex",
      "model": "gpt-5.4-high",
      "role": "logic"
    }
  ],
  "routing": {
    "ui": "ui-specialist",
    "frontend": "ui-specialist",
    "logic": "logic-specialist",
    "backend": "logic-specialist",
    "tests": "logic-specialist"
  },
  "defaults": {
    "autoTest": true,
    "writeStrategy": "serialized",
    "maxConcurrentNonWriters": 3
  },
  "providers": {
    "codex": {
      "command": "codex"
    },
    "claude-code": {
      "command": "claude"
    }
  }
}
```

## Register peers

Register a Codex peer:

```bash
TALK_PEER_ID=codex_demo bun run codex-adapter register
```

Run a long-lived Codex adapter session:

```bash
TALK_PEER_ID=codex_demo bun run codex-adapter session
```

Run the Claude MCP adapter:

```bash
TALK_PEER_ID=claude_demo bun run claude-mcp
```

Run the Codex MCP adapter:

```bash
TALK_PEER_ID=codex_demo bun run codex-mcp
```

Run Codex through the wrapper:

```bash
TALK_PEER_ID=codex_demo bun run codextalk
```

This wrapper:

- ensures the broker is up
- reconfigures the Codex `talk` MCP entry for the current peer ID
- starts Codex with `--no-alt-screen`
- polls the inbox and prints inbound events in the terminal as `codextalk` notices
- auto-runs `codex exec` for new inbound messages and handoffs by default

By default:

- Codex advertises role hints `logic,refactor`
- Claude advertises role hints `ui,ux`

Override summary or roles:

```bash
TALK_PEER_ID=claude_demo TALK_SUMMARY="Claude for React UI" TALK_ROLE_HINTS=ui,react bun run claude-mcp
```

## Example workflow

Terminal 1: start broker

```bash
bun run broker
```

Terminal 2: register Codex

```bash
TALK_PEER_ID=codex_demo bun run codex-adapter register
```

Terminal 3: run Claude adapter

```bash
TALK_PEER_ID=claude_demo bun run claude-mcp
```

Terminal 4: run Codex MCP adapter if you want Codex-side MCP notifications too

```bash
TALK_PEER_ID=codex_demo bun run codex-mcp
```

Terminal 4: verify peers

```bash
bun run cli peers
```

Create a handoff from Codex to Claude:

```bash
bun run cli handoff \
  --from codex_demo \
  --to claude_demo \
  --title "Build the UI" \
  --goal "Create a React UI for the completed state machine" \
  --context "Business logic is already implemented in src/state.ts and src/api.ts" \
  --file src/state.ts \
  --file src/api.ts \
  --constraint "Do not change reducer semantics" \
  --acceptance "Render loading, success, and error states" \
  --acceptance "Reuse existing action creators"
```

Read Claude's inbox:

```bash
bun run cli inbox claude_demo
```

Mark the handoff accepted:

```bash
bun run cli handoff-status \
  --id <handoff-id> \
  --from claude_demo \
  --state accepted \
  --body "Starting the UI implementation."
```

Send a patch artifact back:

```bash
bun run cli send-artifact \
  --from claude_demo \
  --to codex_demo \
  --thread <thread-id> \
  --kind patch_unified \
  --file ./ui.patch \
  --mime text/x-diff
```

Inspect the full thread:

```bash
bun run cli thread <thread-id>
```

## CLI command reference

```bash
bun run cli status
bun run cli peers
bun run cli threads
bun run cli thread <thread-id>
bun run cli inbox <peer-id>
bun run cli send --from <peer-id> --to <peer-id> --message <text> [--thread <thread-id>]
bun run cli handoff --from <peer-id> --to <peer-id> --title <title> --goal <text> --context <text> [--thread <thread-id>] [--file <path>]...
bun run cli send-artifact --from <peer-id> --to <peer-id> --kind <kind> (--file <path> | --text <text>) [--thread <thread-id>]
bun run cli handoff-status --id <handoff-id> --from <peer-id> --state <state> [--body <text>]
bun run cli tail --peer <peer-id>
bun run cli doctor
bun run cli kill-broker
```

## Connect Claude Code

Register `talk` as a user-scoped MCP server for Claude:

```bash
claude mcp add --scope user --transport stdio talk -- env TALK_PROVIDER=claude-code bun /Users/anurag/kafka/talk/adapters/claude-mcp/src/index.ts
```

Start Claude with development channels enabled:

```bash
TALK_PEER_ID=claude_demo claude --dangerously-skip-permissions --dangerously-load-development-channels
```

Claude uses background polling plus `notifications/claude/channel`, so inbound handoffs should show up immediately in-session.

## Connect Codex

Register `talk` as an MCP server for Codex:

```bash
codex mcp add talk --env TALK_PROVIDER=codex --env TALK_PEER_ID=codex_demo -- bun /Users/anurag/kafka/talk/adapters/codex-mcp/src/index.ts
```

Then start Codex normally:

```bash
codex
```

Codex uses the same polling loop, but inbound events are surfaced via standard MCP `notifications/message` rather than a Claude-specific channel.

## Recommended interactive test

1. Start the broker: `bun run broker`
2. Add the `talk` MCP server to Claude and Codex if you have not already.
3. Start Claude with `TALK_PEER_ID=claude_demo`.
4. Start Codex with `TALK_PEER_ID=codex_demo`.
5. In Codex, ask it to use `talk_create_handoff` to send work to `claude_demo`.
6. Claude should receive the handoff notification and can inspect it with `talk_get_inbox` or `talk_open_thread`.
7. Claude can respond with `talk_update_handoff_status`, `talk_send_message`, or `talk_send_artifact`.

## Recommended Codex workflow

For Codex, prefer the wrapper instead of launching `codex` directly:

```bash
TALK_PEER_ID=codex_demo bun run codextalk
```

Then in Claude, send a message or handoff to `codex_demo`.

The Codex UI still does not have a Claude-style channel surface, but the wrapper will print inbound events in the terminal and can auto-reply using `codex exec`.

Disable auto-reply if you only want visibility:

```bash
CODEXTALK_AUTO_REPLY=0 TALK_PEER_ID=codex_demo bun run codextalk
```

## Environment variables

- `TALK_HOST`: broker host, default `127.0.0.1`
- `TALK_PORT`: broker port, default `7899`
- `TALK_DB`: SQLite path, default `~/.talk.db`
- `TALK_PEER_ID`: adapter peer ID override
- `TALK_SESSION_LABEL`: adapter session label override
- `TALK_SUMMARY`: adapter summary override
- `TALK_ROLE_HINTS`: comma-separated role hints override

If `TALK_PORT` is not set, the broker falls back to `7899`. If `TALK_DB` is not set, it falls back to `~/.talk.db`.

## Docker

Build the image:

```bash
docker build -t talk .
```

Run the broker in Docker:

```bash
docker run --rm \
  -p 7899:7899 \
  -e TALK_HOST=0.0.0.0 \
  -e TALK_PORT=7899 \
  -e TALK_DB=/data/talk.db \
  -v talk-data:/data \
  talk
```

Run with Docker Compose:

```bash
docker compose up --build
```

Override Compose settings with env values:

```bash
TALK_PORT=9000 TALK_DB=/data/custom-talk.db docker compose up --build
```

## Verification

Typecheck:

```bash
bun run typecheck
```

Run tests:

```bash
bun test
```

## Current limitations

- localhost only
- trusted same-user model
- no remote auth or multi-machine support
- no autonomous execution contract
- text-based artifacts only
