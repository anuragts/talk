import { runPeerMcpServer } from "@talk/peer-mcp/src/server.ts";

runPeerMcpServer({
  provider: "claude-code",
  defaultSessionLabel: "Claude Code",
  defaultSummary: "Claude peer ready for UI and UX handoffs",
  defaultRoleHints: ["ui", "ux"],
  defaultCapabilities: [
    "can_message",
    "can_send_artifact.text_snippet",
    "can_send_artifact.patch_unified",
    "can_send_artifact.json_result",
    "can_update_status",
    "can_join_thread",
  ],
  serverName: "talk-claude-mcp",
}).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
