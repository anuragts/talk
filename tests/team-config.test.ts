import { describe, expect, test } from "bun:test";
import { createSampleTalkConfig, normalizeTalkTeamConfig, teamConfigSchema } from "@talk/team-config/src/index.ts";

describe("team config", () => {
  test("sample config validates", () => {
    const sample = createSampleTalkConfig();
    const parsed = teamConfigSchema.parse(sample);
    expect(parsed.leader).toBe("tech-lead");
    expect(parsed.team.length).toBeGreaterThanOrEqual(3);
  });

  test("normalization fills provider defaults", () => {
    const normalized = normalizeTalkTeamConfig({
      version: 1,
      leader: "lead",
      team: [
        {
          name: "lead",
          provider: "codex",
          model: "gpt-5.4-high",
          role: "leader",
        },
      ],
    });

    expect(normalized.defaults?.autoTest).toBe(true);
    expect(normalized.defaults?.writeStrategy).toBe("serialized");
    expect(normalized.providers?.codex?.command).toBe("codex");
    expect(normalized.providers?.["claude-code"]?.command).toBe("claude");
  });
});
