# Claude Adapter

The Claude adapter is an MCP server over stdio.

## Tools

- `talk_list_peers`
- `talk_get_inbox`
- `talk_open_thread`
- `talk_send_message`
- `talk_create_handoff`
- `talk_send_artifact`
- `talk_update_handoff_status`
- `talk_set_summary`
- `talk_register_self`

## Defaults

- provider: `claude-code`
- adapter kind: `mcp`
- default role hints: `ui,ux`

## Run

```bash
bun run claude-mcp
```
