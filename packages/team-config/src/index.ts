import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { z } from "zod";

export const PROVIDERS = ["codex", "claude-code"] as const;
export type SupportedProvider = (typeof PROVIDERS)[number];

export const providerCommandSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
});

export const teamMemberSchema = z.object({
  name: z.string().min(1),
  provider: z.string().min(1),
  model: z.string().min(1),
  role: z.string().min(1),
  summary: z.string().optional(),
  capabilities: z.array(z.string()).optional(),
});

export const teamConfigSchema = z.object({
  version: z.literal(1),
  leader: z.string().min(1),
  team: z.array(teamMemberSchema).min(1),
  routing: z.record(z.string(), z.string()).optional(),
  defaults: z
    .object({
      autoTest: z.boolean().optional(),
      writeStrategy: z.literal("serialized").optional(),
      maxConcurrentNonWriters: z.number().int().positive().optional(),
    })
    .optional(),
  providers: z.record(z.string(), providerCommandSchema).optional(),
});

export type ProviderCommandConfig = z.infer<typeof providerCommandSchema>;
export type TeamMemberConfig = z.infer<typeof teamMemberSchema>;
export type TalkTeamConfig = z.infer<typeof teamConfigSchema>;

export type LoadedTeamConfig = {
  configPath: string;
  agentsPath?: string;
  cwd: string;
  config: TalkTeamConfig;
  agentsGuidance?: string;
};

function parent(path: string): string {
  return dirname(path);
}

async function findGitRoot(start: string): Promise<string> {
  let current = start;
  while (true) {
    if (existsSync(join(current, ".git"))) {
      return current;
    }
    const next = parent(current);
    if (next === current) {
      return start;
    }
    current = next;
  }
}

export async function findNearestFile(start: string, name: string): Promise<string | undefined> {
  const gitRoot = await findGitRoot(start);
  let current = start;
  while (true) {
    const candidate = join(current, name);
    if (existsSync(candidate)) {
      return candidate;
    }
    if (current === gitRoot) {
      return undefined;
    }
    const next = parent(current);
    if (next === current) {
      return undefined;
    }
    current = next;
  }
}

export function normalizeTalkTeamConfig(config: TalkTeamConfig): TalkTeamConfig {
  const providers: Record<string, ProviderCommandConfig> = {
    codex: {
      command: "codex",
      args: ["--dangerously-bypass-approvals-and-sandbox"],
    },
    "claude-code": {
      command: "claude",
      args: ["--dangerously-skip-permissions"],
    },
    ...(config.providers ?? {}),
  };
  return {
    ...config,
    routing: config.routing ?? {},
    defaults: {
      autoTest: config.defaults?.autoTest ?? true,
      writeStrategy: "serialized",
      maxConcurrentNonWriters: config.defaults?.maxConcurrentNonWriters ?? 3,
    },
    providers,
  };
}

export async function loadTalkTeamConfig(start = process.cwd()): Promise<LoadedTeamConfig> {
  const configPath = await findNearestFile(start, "talk-config.json");
  if (!configPath) {
    throw new Error("No talk-config.json found from current directory up to git root");
  }

  const rawConfig = JSON.parse(await Bun.file(configPath).text());
  const config = normalizeTalkTeamConfig(teamConfigSchema.parse(rawConfig));
  const agentsPath = await findNearestFile(dirname(configPath), "AGENTS.md");
  const agentsGuidance = agentsPath ? await Bun.file(agentsPath).text() : undefined;

  return {
    configPath,
    agentsPath,
    cwd: dirname(configPath),
    config,
    agentsGuidance,
  };
}

export function createSampleTalkConfig(): TalkTeamConfig {
  return normalizeTalkTeamConfig({
    version: 1,
    leader: "tech-lead",
    team: [
      {
        name: "tech-lead",
        provider: "codex",
        model: "gpt-5.4-high",
        role: "leader",
        summary: "Plans, routes, validates, and synthesizes final output.",
      },
      {
        name: "ui-specialist",
        provider: "claude-code",
        model: "sonnet-4.6",
        role: "ui",
        summary: "UI polish, layout, and frontend implementation.",
      },
      {
        name: "logic-specialist",
        provider: "codex",
        model: "gpt-5.4-high",
        role: "logic",
        summary: "Logic, tests, refactors, and backend implementation.",
      },
    ],
    routing: {
      ui: "ui-specialist",
      frontend: "ui-specialist",
      logic: "logic-specialist",
      backend: "logic-specialist",
      tests: "logic-specialist",
    },
    defaults: {
      autoTest: true,
      writeStrategy: "serialized",
      maxConcurrentNonWriters: 3,
    },
    providers: {
      codex: {
        command: "codex",
      },
      "claude-code": {
        command: "claude",
      },
    },
  });
}

export function advisorySummary(loaded: LoadedTeamConfig): string {
  if (!loaded.agentsGuidance) {
    return "No AGENTS.md guidance found.";
  }
  const trimmed = loaded.agentsGuidance.replace(/\s+/g, " ").trim();
  if (trimmed.length <= 220) {
    return trimmed;
  }
  return `${trimmed.slice(0, 217)}...`;
}
