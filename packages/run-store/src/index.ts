import { join } from "node:path";
import { mkdir } from "node:fs/promises";

export type TeamRunStatus = "planning" | "running" | "blocked" | "completed" | "failed" | "cancelled";

export type RunPlanStep = {
  stepId: string;
  title: string;
  description: string;
  owner?: string;
  state: "pending" | "running" | "completed" | "blocked" | "failed";
};

export type Assignment = {
  assignmentId: string;
  agentName: string;
  intent: string;
  threadId?: string;
  state: "queued" | "running" | "completed" | "failed";
  writeAccess: boolean;
};

export type TeamRun = {
  runId: string;
  goal: string;
  status: TeamRunStatus;
  leader: string;
  plan: RunPlanStep[];
  activeAssignments: Assignment[];
  transcriptPath?: string;
  createdAt: string;
  updatedAt: string;
};

export type RunTranscriptEntry = {
  at: string;
  kind:
    | "user"
    | "leader"
    | "worker"
    | "assignment"
    | "plan"
    | "result"
    | "status"
    | "system"
    | "error";
  agent?: string;
  title: string;
  body: string;
  metadata?: Record<string, string | number | boolean | null>;
};

export class FileRunStore {
  constructor(private readonly rootDir: string) {}

  private runsDir() {
    return join(this.rootDir, ".talk-team", "runs");
  }

  private transcriptsDir() {
    return join(this.rootDir, ".talk-team", "transcripts");
  }

  private logsDir() {
    return join(this.rootDir, ".talk-team", "logs");
  }

  async ensure(): Promise<void> {
    await mkdir(this.runsDir(), { recursive: true });
    await mkdir(this.transcriptsDir(), { recursive: true });
    await mkdir(this.logsDir(), { recursive: true });
    await Bun.write(join(this.runsDir(), ".keep"), "");
    await Bun.write(join(this.transcriptsDir(), ".keep"), "");
    await Bun.write(join(this.logsDir(), ".keep"), "");
  }

  async saveRun(run: TeamRun): Promise<void> {
    await this.ensure();
    await Bun.write(join(this.runsDir(), `${run.runId}.json`), JSON.stringify(run, null, 2));
  }

  async loadRun(runId: string): Promise<TeamRun | undefined> {
    const path = join(this.runsDir(), `${runId}.json`);
    const file = Bun.file(path);
    if (!(await file.exists())) {
      return undefined;
    }
    return JSON.parse(await file.text()) as TeamRun;
  }

  async appendTranscript(runId: string, entry: RunTranscriptEntry): Promise<void> {
    await this.ensure();
    const path = join(this.transcriptsDir(), `${runId}.jsonl`);
    const previous = (await Bun.file(path).exists()) ? `${await Bun.file(path).text()}\n` : "";
    await Bun.write(path, `${previous}${JSON.stringify(entry)}`);
  }

  async readTranscript(runId: string): Promise<RunTranscriptEntry[]> {
    const path = join(this.transcriptsDir(), `${runId}.jsonl`);
    const file = Bun.file(path);
    if (!(await file.exists())) {
      return [];
    }
    return (await file.text())
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as RunTranscriptEntry);
  }

  logPath(runId: string): string {
    return join(this.logsDir(), `${runId}.log`);
  }

  async appendLog(runId: string, text: string): Promise<void> {
    await this.ensure();
    const path = this.logPath(runId);
    const previous = (await Bun.file(path).exists()) ? await Bun.file(path).text() : "";
    const next = previous ? `${previous}\n${text}` : text;
    await Bun.write(path, next);
  }
}
