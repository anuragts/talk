# Codex Adapter

The Codex adapter is a native local shim around the shared broker client.

## Commands

- `register`
- `heartbeat`
- `inbox`
- `send`
- `handoff`
- `artifact`
- `handoff-status`
- `set-summary`
- `session`

## Defaults

- provider: `codex`
- adapter kind: `native-local`
- default role hints: `logic,refactor`

## Run

```bash
bun run codex-adapter register
```
