import { runPeerMcpServer } from "@talk/peer-mcp/src/server.ts";

runPeerMcpServer({
  provider: "codex",
  defaultSessionLabel: "Codex",
  defaultSummary: "Codex peer optimized for logic and system implementation",
  defaultRoleHints: ["logic", "refactor"],
  defaultCapabilities: [
    "can_message",
    "can_send_artifact.text_snippet",
    "can_send_artifact.patch_unified",
    "can_send_artifact.command_result",
    "can_update_status",
    "can_join_thread",
  ],
  serverName: "talk-codex-mcp",
}).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
