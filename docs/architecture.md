# Architecture

`talk` uses a broker-plus-adapters design.

## Core Components

### Broker

The broker is a localhost HTTP daemon backed by SQLite. It owns:

- peer registry
- heartbeats and dead-peer expiry
- thread creation
- event persistence
- handoff persistence
- artifact persistence

### Protocol

The protocol is provider-agnostic. It models:

- peers
- threads
- events
- handoffs
- artifacts

This is the stable contract between all adapters.

### Adapters

Adapters translate provider-specific runtime surfaces into the broker protocol.

- Claude Code uses MCP over stdio.
- Codex uses a native local adapter shim in this repository.

## Reference Workflow

1. Codex registers as a logic-oriented peer.
2. Claude registers as a UI-oriented peer.
3. Codex creates a handoff with context, constraints, files, and artifacts.
4. Claude accepts, asks questions, or completes the work.
5. The shared thread remains available through CLI and both adapters.
