import { describe, expect, test } from "bun:test";
import { TeamOrchestrator } from "@talk/orchestrator/src/index.ts";
import { createSampleTalkConfig } from "@talk/team-config/src/index.ts";

describe("team orchestrator", () => {
  test("registers configured team members as peers", async () => {
    const registrations: string[] = [];
    const unregistrations: string[] = [];
    const client = {
      registerPeer: async (input: { peerId: string }) => {
        registrations.push(input.peerId);
        return input;
      },
      unregisterPeer: async (peerId: string) => {
        unregistrations.push(peerId);
        return { ok: true };
      },
    };

    const store = {
      ensure: async () => {},
      saveRun: async () => {},
      appendTranscript: async () => {},
      readTranscript: async () => [],
    };

    const orchestrator = new TeamOrchestrator(
      {
        cwd: process.cwd(),
        configPath: `${process.cwd()}/talk-config.json`,
        config: createSampleTalkConfig(),
      },
      client as never,
      store as never,
    );

    await orchestrator.initializePeers();
    expect(registrations).toContain("team_tech-lead");
    expect(registrations).toContain("team_ui-specialist");

    await orchestrator.shutdownPeers();
    expect(unregistrations).toContain("team_logic-specialist");
  });
});
