import type { LoadedTeamConfig, ProviderCommandConfig, TeamMemberConfig } from "@talk/team-config/src/index.ts";

export type WorkerLaunchConfig = {
  runId: string;
  member: TeamMemberConfig;
  providerCommand: ProviderCommandConfig;
  cwd: string;
  env?: Record<string, string>;
};

export type WorkerSession = {
  sessionId: string;
  memberName: string;
  provider: string;
  cwd: string;
  providerSessionId?: string;
};

export type WorkerResult = {
  session: WorkerSession;
  text: string;
  rawOutput: string;
  providerSessionId?: string;
  metadata?: Record<string, string>;
};

export type WorkerStreamEvent =
  | { kind: "message"; text: string }
  | { kind: "command"; command: string; status: "in_progress" | "completed" | "failed"; output?: string }
  | { kind: "file_change"; summary: string }
  | { kind: "status"; text: string };

export interface WorkerAdapter {
  startSession(config: WorkerLaunchConfig): Promise<WorkerSession>;
  runPrompt(session: WorkerSession, prompt: string, onEvent?: (event: WorkerStreamEvent) => void): Promise<WorkerResult>;
  resumePrompt(session: WorkerSession, prompt: string, onEvent?: (event: WorkerStreamEvent) => void): Promise<WorkerResult>;
  stopSession(session: WorkerSession): Promise<void>;
}

export class WorkerCommandError extends Error {
  constructor(
    message: string,
    readonly rawOutput: string,
    readonly exitCode: number,
  ) {
    super(message);
  }
}

function parseStructuredJson(raw: string): { sessionId?: string; text: string; events: WorkerStreamEvent[] } {
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  let sessionId: string | undefined;
  let text = "";
  const events: WorkerStreamEvent[] = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (parsed.type === "thread.started" && typeof parsed.thread_id === "string") {
        sessionId = parsed.thread_id;
        events.push({ kind: "status", text: `thread ${parsed.thread_id} started` });
      }
      if (parsed.type === "item.completed") {
        if (typeof parsed.text === "string") {
          text += `${parsed.text}\n`;
        }
        const item = parsed.item as Record<string, unknown> | undefined;
        if (item?.type === "agent_message" && typeof item.text === "string") {
          text += `${item.text}\n`;
          events.push({ kind: "message", text: item.text });
        }
        if (item?.type === "command_execution" && typeof item.command === "string") {
          events.push({
            kind: "command",
            command: item.command,
            status: item.status === "completed" && item.exit_code === 0 ? "completed" : "failed",
            output: typeof item.aggregated_output === "string" ? item.aggregated_output : undefined,
          });
        }
        if (item?.type === "file_change" && Array.isArray(item.changes)) {
          const changes = item.changes as Array<Record<string, unknown>>;
          const summary = changes
            .map((change) => `${change.kind ?? "change"} ${change.path ?? "unknown file"}`)
            .join(", ");
          events.push({ kind: "file_change", summary });
        }
      }
      if (parsed.type === "item.started") {
        const item = parsed.item as Record<string, unknown> | undefined;
        if (item?.type === "command_execution" && typeof item.command === "string") {
          events.push({
            kind: "command",
            command: item.command,
            status: "in_progress",
          });
        }
      }
      if (!text && typeof parsed.output_text === "string") {
        text = parsed.output_text;
      }
    } catch {
      if (!text) {
        text = `${text}${line}\n`;
      }
    }
  }
  return { sessionId, text: text.trim() || raw.trim(), events };
}

export class CodexWorkerAdapter implements WorkerAdapter {
  async startSession(config: WorkerLaunchConfig): Promise<WorkerSession> {
    return {
      sessionId: `${config.runId}:${config.member.name}`,
      memberName: config.member.name,
      provider: config.member.provider,
      cwd: config.cwd,
    };
  }

  private async exec(
    session: WorkerSession,
    command: string[],
    onEvent?: (event: WorkerStreamEvent) => void,
  ): Promise<WorkerResult> {
    const proc = Bun.spawn(command, {
      cwd: session.cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const rawOutput = `${stdout}${stderr}`.trim();
    if (exitCode !== 0) {
      throw new WorkerCommandError(`Codex worker failed with exit code ${exitCode}`, rawOutput, exitCode);
    }
    const parsed = parseStructuredJson(rawOutput);
    for (const event of parsed.events) {
      onEvent?.(event);
    }
    return {
      session: {
        ...session,
        providerSessionId: parsed.sessionId ?? session.providerSessionId,
      },
      providerSessionId: parsed.sessionId ?? session.providerSessionId,
      text: parsed.text,
      rawOutput,
    };
  }

  async runPrompt(session: WorkerSession, prompt: string, onEvent?: (event: WorkerStreamEvent) => void): Promise<WorkerResult> {
    const command = [
      "codex",
      "exec",
      "--skip-git-repo-check",
      "--json",
      "--dangerously-bypass-approvals-and-sandbox",
      prompt,
    ];
    return this.exec(session, command, onEvent);
  }

  async resumePrompt(session: WorkerSession, prompt: string, onEvent?: (event: WorkerStreamEvent) => void): Promise<WorkerResult> {
    if (!session.providerSessionId) {
      return this.runPrompt(session, prompt, onEvent);
    }
    const command = [
      "codex",
      "exec",
      "resume",
      session.providerSessionId,
      "--skip-git-repo-check",
      "--json",
      "--dangerously-bypass-approvals-and-sandbox",
      prompt,
    ];
    return this.exec(session, command, onEvent);
  }

  async stopSession(_session: WorkerSession): Promise<void> {}
}

export class ClaudeWorkerAdapter implements WorkerAdapter {
  async startSession(config: WorkerLaunchConfig): Promise<WorkerSession> {
    return {
      sessionId: `${config.runId}:${config.member.name}`,
      memberName: config.member.name,
      provider: config.member.provider,
      cwd: config.cwd,
      providerSessionId: crypto.randomUUID(),
    };
  }

  private async exec(session: WorkerSession, command: string[]): Promise<WorkerResult> {
    const proc = Bun.spawn(command, {
      cwd: session.cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const rawOutput = `${stdout}${stderr}`.trim();
    if (exitCode !== 0) {
      throw new WorkerCommandError(`Claude worker failed with exit code ${exitCode}`, rawOutput, exitCode);
    }
    return {
      session,
      providerSessionId: session.providerSessionId,
      text: stdout.trim() || stderr.trim(),
      rawOutput,
    };
  }

  async runPrompt(session: WorkerSession, prompt: string): Promise<WorkerResult> {
    const command = [
      "claude",
      "-p",
      prompt,
      "--output-format",
      "text",
      "--permission-mode",
      "bypassPermissions",
      "--session-id",
      session.providerSessionId!,
    ];
    return this.exec(session, command);
  }

  async resumePrompt(session: WorkerSession, prompt: string): Promise<WorkerResult> {
    return this.runPrompt(session, prompt);
  }

  async stopSession(_session: WorkerSession): Promise<void> {}
}

export function providerConfigFor(loaded: LoadedTeamConfig, member: TeamMemberConfig): ProviderCommandConfig {
  const providerConfig = loaded.config.providers?.[member.provider];
  if (providerConfig) {
    return providerConfig;
  }
  throw new Error(`No provider command configured for ${member.provider}`);
}

export function createWorkerAdapter(member: TeamMemberConfig): WorkerAdapter {
  switch (member.provider) {
    case "codex":
      return new CodexWorkerAdapter();
    case "claude-code":
      return new ClaudeWorkerAdapter();
    default:
      throw new Error(`Unsupported provider ${member.provider}`);
  }
}
