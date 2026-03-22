import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TalkClient } from "@talk/client/src/index.ts";

const port = 7909;
const dbPath = `/tmp/talk-integration-${crypto.randomUUID()}.db`;
const broker = Bun.spawn(["bun", "run", "apps/broker/src/index.ts"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    TALK_PORT: String(port),
    TALK_DB: dbPath,
  },
  stdout: "pipe",
  stderr: "pipe",
});

const client = new TalkClient({
  baseUrl: `http://127.0.0.1:${port}`,
});

async function waitForBroker() {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      await client.status();
      return;
    } catch {
      await Bun.sleep(100);
    }
  }
  throw new Error("broker did not start");
}

beforeAll(async () => {
  await waitForBroker();
});

afterAll(async () => {
  await client.killBroker().catch(() => undefined);
  await broker.exited;
  await Bun.file(dbPath).delete().catch(() => undefined);
});

describe("talk broker integration", () => {
  test("registers peers and completes a handoff workflow", async () => {
    const codex = await client.registerPeer({
      peerId: "codex_demo",
      provider: "codex",
      adapterKind: "native-local",
      sessionLabel: "Codex Demo",
      summary: "Implements logic",
      roleHints: ["logic", "typescript"],
      capabilities: ["can_message", "can_send_artifact.patch_unified", "can_update_status"],
    });

    const claude = await client.registerPeer({
      peerId: "claude_demo",
      provider: "claude-code",
      adapterKind: "mcp",
      sessionLabel: "Claude Demo",
      summary: "Builds UI",
      roleHints: ["ui", "ux"],
      capabilities: ["can_message", "can_send_artifact.patch_unified", "can_update_status"],
    });

    expect(codex.peerId).toBe("codex_demo");
    expect(claude.peerId).toBe("claude_demo");

    const created = await client.createHandoff({
      fromPeerId: "codex_demo",
      toPeerId: "claude_demo",
      title: "Build the UI",
      goal: "Create the React UI for the finished state machine",
      contextSummary: "All logic is implemented in src/state.ts",
      filesOfInterest: ["src/state.ts", "src/api.ts"],
      constraints: ["Do not change reducer semantics"],
      acceptanceCriteria: ["Render loading, success, and error states"],
      artifacts: [
        {
          kind: "patch_unified",
          title: "logic.diff",
          mimeType: "text/x-diff",
          content: "--- a/src/state.ts\n+++ b/src/state.ts\n@@\n+export const ready = true;\n",
        },
      ],
    });

    expect(created.thread.kind).toBe("handoff");
    expect(created.event.handoff?.status).toBe("proposed");

    const claudeInbox = await client.getInbox("claude_demo");
    const handoffEvent = claudeInbox.events.find((event: { kind: string }) => event.kind === "handoff");
    expect(handoffEvent).toBeDefined();

    const codexInboxAfterOwnSend = await client.getInbox("codex_demo");
    expect(codexInboxAfterOwnSend.events.find((event: { eventId: string }) => event.eventId === created.event.eventId)).toBeUndefined();

    const handoffId = created.event.handoff?.handoffId;
    expect(handoffId).toBeString();

    const accepted = await client.updateHandoffStatus(handoffId as string, {
      fromPeerId: "claude_demo",
      status: "accepted",
      body: "Starting UI implementation now.",
    });
    expect(accepted.kind).toBe("status_update");

    const completed = await client.updateHandoffStatus(handoffId as string, {
      fromPeerId: "claude_demo",
      status: "completed",
      body: "UI patch ready for review.",
    });
    expect(completed.kind).toBe("status_update");

    const events = await client.getThreadEvents(created.thread.threadId);
    expect(events.length).toBeGreaterThanOrEqual(3);

    const completionEvent = events.find(
      (event: { kind: string; metadata?: Record<string, string> }) =>
        event.kind === "status_update" && event.metadata?.status === "completed",
    );
    expect(completionEvent).toBeDefined();
  });
});
