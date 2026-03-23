import { TalkClient } from "@talk/client/src/index.ts";
import { makeId, nowIso } from "@talk/protocol/src/index.ts";
import type { LoadedTeamConfig, TeamMemberConfig, TalkTeamConfig } from "@talk/team-config/src/index.ts";
import { FileRunStore, type Assignment, type RunPlanStep, type TeamRun } from "@talk/run-store/src/index.ts";
import {
  createWorkerAdapter,
  providerConfigFor,
  WorkerCommandError,
  type WorkerResult,
  type WorkerSession,
  type WorkerStreamEvent,
} from "@talk/worker-adapters/src/index.ts";

type PlanCategory = "ui" | "frontend" | "logic" | "backend" | "tests" | "review" | "general";

type LeaderPlan = {
  summary: string;
  steps: Array<{
    title: string;
    description: string;
    category: PlanCategory;
    requiresWrite: boolean;
    suggestedAgent?: string;
  }>;
};

export type TeamEvent =
  | { type: "run-started"; run: TeamRun }
  | { type: "status"; title: string; body: string }
  | { type: "plan"; plan: RunPlanStep[]; summary: string }
  | { type: "assignment"; assignment: Assignment; body: string }
  | { type: "worker-stream"; assignment: Assignment; event: WorkerStreamEvent }
  | { type: "worker-result"; assignment: Assignment; result: WorkerResult }
  | { type: "run-finished"; run: TeamRun; summary: string }
  | { type: "error"; message: string };

export type TeamUiState = {
  config: TalkTeamConfig;
  run?: TeamRun;
  messages: Array<{ at: string; author: string; body: string; kind: string }>;
  agents: Array<{ name: string; provider: string; role: string; status: string }>;
  activity: Array<{ at: string; body: string }>;
};

export class TeamOrchestrator {
  private readonly sessions = new Map<string, WorkerSession>();
  private readonly writeLock = { owner: undefined as string | undefined };

  constructor(
    private readonly loaded: LoadedTeamConfig,
    private readonly client = new TalkClient(),
    private readonly store = new FileRunStore(loaded.cwd),
  ) {}

  async initializePeers(): Promise<void> {
    for (const member of this.loaded.config.team) {
      await this.client.registerPeer({
        peerId: `team_${member.name}`,
        provider: member.provider,
        adapterKind: "team-worker",
        sessionLabel: member.name,
        workspaceRoot: this.loaded.cwd,
        cwd: this.loaded.cwd,
        summary: member.summary ?? `${member.role} worker`,
        roleHints: [member.role],
        capabilities: member.capabilities ?? ["can_message", "can_join_thread", "can_update_status"],
      });
    }
  }

  async shutdownPeers(): Promise<void> {
    for (const member of this.loaded.config.team) {
      try {
        await this.client.unregisterPeer(`team_${member.name}`);
      } catch {
        // best effort shutdown
      }
    }
  }

  async runGoal(goal: string, onEvent?: (event: TeamEvent) => Promise<void> | void): Promise<TeamRun> {
    await this.store.ensure();
    const runId = makeId("run");
    const run: TeamRun = {
      runId,
      goal,
      status: "planning",
      leader: this.loaded.config.leader,
      plan: [],
      activeAssignments: [],
      createdAt: nowIso(),
      updatedAt: nowIso(),
      transcriptPath: `${this.loaded.cwd}/.talk-team/transcripts/${runId}.jsonl`,
    };
    await this.store.saveRun(run);
    await this.store.appendTranscript(runId, {
      at: nowIso(),
      kind: "user",
      title: "Goal",
      body: goal,
    });
    await onEvent?.({ type: "run-started", run });
    await onEvent?.({ type: "status", title: "Leader", body: `Planning with ${this.loaded.config.leader}` });

    const leaderPlan = await this.createPlan(run, goal);
    run.plan = leaderPlan.steps.map((step, index) => ({
      stepId: makeId(`step${index + 1}`),
      title: step.title,
      description: step.description,
      owner: this.pickAgent(step.category, step.suggestedAgent).name,
      state: "pending",
    }));
    if (this.loaded.config.defaults?.autoTest && !run.plan.some((step) => /test/i.test(step.title))) {
      run.plan.push({
        stepId: makeId("step"),
        title: "Run validation and tests",
        description: "Run or add the most appropriate verification for the completed work and summarize gaps.",
        owner: this.pickAgent("tests").name,
        state: "pending",
      });
    }

    await this.store.appendTranscript(runId, {
      at: nowIso(),
      kind: "plan",
      agent: this.loaded.config.leader,
      title: "Plan",
      body: leaderPlan.summary,
      metadata: { steps: run.plan.length },
    });
    run.status = "running";
    run.updatedAt = nowIso();
    await this.store.saveRun(run);
    await onEvent?.({ type: "plan", plan: run.plan, summary: leaderPlan.summary });

    for (const step of run.plan) {
      step.state = "running";
      run.updatedAt = nowIso();
      const assignee = this.member(step.owner!);
      const thread = await this.client.createThread({
        kind: "handoff",
        createdByPeerId: `team_${this.loaded.config.leader}`,
        participantPeerIds: [`team_${this.loaded.config.leader}`, `team_${assignee.name}`],
        subject: step.title,
      });
      const assignment: Assignment = {
        assignmentId: makeId("assignment"),
        agentName: assignee.name,
        intent: step.description,
        threadId: thread.threadId as string,
        state: "running",
        writeAccess: !/test|review/i.test(step.title),
      };
      run.activeAssignments = [assignment];
      await this.store.appendTranscript(runId, {
        at: nowIso(),
        kind: "assignment",
        agent: assignee.name,
        title: step.title,
        body: step.description,
        metadata: {
          threadId: assignment.threadId ?? "",
          writeAccess: assignment.writeAccess,
        },
      });
      await onEvent?.({
        type: "assignment",
        assignment,
        body: `${assignee.name} is handling "${step.title}"`,
      });
      await onEvent?.({ type: "status", title: "Assignment", body: `${assignee.name} started ${step.title}` });

      if (assignment.writeAccess) {
        this.writeLock.owner = assignee.name;
      }

      let result: WorkerResult;
      try {
        result = await this.executeStep(run, step, assignee, assignment, onEvent);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const raw =
          error instanceof WorkerCommandError
            ? error.rawOutput
            : error instanceof Error
              ? error.stack ?? error.message
              : String(error);
        await this.store.appendLog(
          run.runId,
          [
            `[${nowIso()}] worker failure`,
            `step=${step.title}`,
            `agent=${assignee.name}`,
            message,
            raw,
          ].join("\n"),
        );
        step.state = "failed";
        run.status = "failed";
        run.updatedAt = nowIso();
        await this.store.appendTranscript(run.runId, {
          at: nowIso(),
          kind: "error",
          agent: assignee.name,
          title: `Failure: ${step.title}`,
          body: `${message}\nLog: ${this.store.logPath(run.runId)}`,
        });
        await this.store.saveRun(run);
        await onEvent?.({
          type: "error",
          message: `${assignee.name} failed during "${step.title}". Log: ${this.store.logPath(run.runId)}`,
        });
        return run;
      }
      assignment.state = "completed";
      run.updatedAt = nowIso();
      await this.store.appendTranscript(runId, {
        at: nowIso(),
        kind: "result",
        agent: assignee.name,
        title: `Result: ${step.title}`,
        body: result.text,
      });
      await onEvent?.({ type: "worker-result", assignment, result });

      const review = await this.reviewStep(run, step, result);
      await this.store.appendTranscript(runId, {
        at: nowIso(),
        kind: "leader",
        agent: this.loaded.config.leader,
        title: `Leader review: ${step.title}`,
        body: review,
      });

      if (/retry|required|blocked/i.test(review)) {
        step.state = "blocked";
        run.status = "blocked";
        run.updatedAt = nowIso();
        await this.store.saveRun(run);
        await onEvent?.({
          type: "error",
          message: `Leader blocked on ${step.title}: ${review}`,
        });
        return run;
      }

      step.state = "completed";
      this.writeLock.owner = undefined;
      run.activeAssignments = [];
      await this.store.saveRun(run);
    }

    const summary = await this.finalSummary(run);
    run.status = "completed";
    run.updatedAt = nowIso();
    await this.store.appendTranscript(runId, {
      at: nowIso(),
      kind: "leader",
      agent: this.loaded.config.leader,
      title: "Final summary",
      body: summary,
    });
    await this.store.saveRun(run);
    await onEvent?.({ type: "run-finished", run, summary });
    return run;
  }

  private leader(): TeamMemberConfig {
    return this.member(this.loaded.config.leader);
  }

  private async createPlan(run: TeamRun, goal: string): Promise<LeaderPlan> {
    const leader = this.leader();
    const session = await this.sessionFor(run, leader);
    const response = await createWorkerAdapter(leader).runPrompt(
      session,
      [
        `You are the leader agent "${leader.name}" for a local multi-agent coding team.`,
        `Project config: ${JSON.stringify(this.loaded.config)}`,
        `Advisory guidance: ${this.loaded.agentsGuidance ?? "none"}`,
        `Create a concise execution plan for this user goal: ${goal}`,
        "Return strict JSON with shape:",
        '{"summary":"...","steps":[{"title":"...","description":"...","category":"ui|frontend|logic|backend|tests|review|general","requiresWrite":true,"suggestedAgent":"optional"}]}',
        "Prefer serialized writes. Keep the plan short and execution-ready.",
      ].join("\n\n"),
    );
    try {
      return JSON.parse(response.text) as LeaderPlan;
    } catch {
      await this.store.appendLog(
        run.runId,
        [`[${nowIso()}] plan parse fallback`, response.rawOutput || response.text].join("\n"),
      );
      return {
        summary: response.text,
        steps: [
          {
            title: "Implement requested work",
            description: goal,
            category: "general",
            requiresWrite: true,
          },
        ],
      };
    }
  }

  private async executeStep(
    run: TeamRun,
    step: RunPlanStep,
    assignee: TeamMemberConfig,
    assignment: Assignment,
    onEvent?: (event: TeamEvent) => Promise<void> | void,
  ): Promise<WorkerResult> {
    await this.client.createHandoff({
      threadId: assignment.threadId,
      fromPeerId: `team_${this.loaded.config.leader}`,
      toPeerId: `team_${assignee.name}`,
      title: step.title,
      goal: step.description,
      contextSummary: `User goal: ${run.goal}\nRole: ${assignee.role}\nAdvisory: ${this.loaded.agentsGuidance ?? "none"}`,
      constraints: [
        "Work inside the current project only.",
        "Return a concise implementation summary and verification notes.",
        "If you perform writes, keep them serialized and focused on your assignment.",
      ],
      acceptanceCriteria: [
        "Provide concrete outcome summary.",
        "Mention files touched and tests run when applicable.",
      ],
      suggestedRole: assignee.role,
    });

    const session = await this.sessionFor(run, assignee);
    const adapter = createWorkerAdapter(assignee);
    const prompt = [
      `You are worker "${assignee.name}" with role "${assignee.role}".`,
      `User goal: ${run.goal}`,
      `Your assignment: ${step.title}`,
      step.description,
      `AGENTS guidance: ${this.loaded.agentsGuidance ?? "none"}`,
      this.writeLock.owner === assignee.name
        ? "You currently hold the write lock for the workspace."
        : "Do not mutate the workspace unless explicitly needed for your assignment.",
      "Execute the assignment and return a concise summary, files touched, and verification performed.",
    ].join("\n\n");
    const result = session.providerSessionId
      ? await adapter.resumePrompt(session, prompt, async (event) => {
          await this.store.appendTranscript(run.runId, {
            at: nowIso(),
            kind: "status",
            agent: assignee.name,
            title: `${step.title} stream`,
            body:
              event.kind === "message"
                ? event.text
                : event.kind === "command"
                  ? `${event.status} ${event.command}${event.output ? `\n${event.output}` : ""}`
                  : event.kind === "file_change"
                    ? event.summary
                    : event.text,
          });
          await onEvent?.({ type: "worker-stream", assignment, event });
        })
      : await adapter.runPrompt(session, prompt, async (event) => {
          await this.store.appendTranscript(run.runId, {
            at: nowIso(),
            kind: "status",
            agent: assignee.name,
            title: `${step.title} stream`,
            body:
              event.kind === "message"
                ? event.text
                : event.kind === "command"
                  ? `${event.status} ${event.command}${event.output ? `\n${event.output}` : ""}`
                  : event.kind === "file_change"
                    ? event.summary
                    : event.text,
          });
          await onEvent?.({ type: "worker-stream", assignment, event });
        });
    this.sessions.set(assignee.name, result.session);
    await this.store.appendLog(
      run.runId,
      [
        `[${nowIso()}] worker result`,
        `step=${step.title}`,
        `agent=${assignee.name}`,
        result.rawOutput,
      ].join("\n"),
    );
    await this.client.createEvent({
      threadId: assignment.threadId!,
      kind: "response",
      fromPeerId: `team_${assignee.name}`,
      toPeerId: `team_${this.loaded.config.leader}`,
      body: result.text,
    });
    return result;
  }

  private async reviewStep(run: TeamRun, step: RunPlanStep, result: WorkerResult): Promise<string> {
    const leader = this.leader();
    const adapter = createWorkerAdapter(leader);
    const session = await this.sessionFor(run, leader);
    const response = session.providerSessionId
      ? await adapter.resumePrompt(
          session,
          [
            `Review this completed worker step and decide if it is acceptable.`,
            `Step: ${step.title}`,
            `Description: ${step.description}`,
            `Worker result: ${result.text}`,
            'Reply with a short decision. Use "accepted" if good. Use "retry required: ..." or "blocked: ..." if not.',
          ].join("\n\n"),
        )
      : await adapter.runPrompt(
          session,
          [
            `Review this completed worker step and decide if it is acceptable.`,
            `Step: ${step.title}`,
            `Description: ${step.description}`,
            `Worker result: ${result.text}`,
            'Reply with a short decision. Use "accepted" if good. Use "retry required: ..." or "blocked: ..." if not.',
          ].join("\n\n"),
        );
    this.sessions.set(leader.name, response.session);
    return response.text;
  }

  private async finalSummary(run: TeamRun): Promise<string> {
    const leader = this.leader();
    const transcript = await this.store.readTranscript(run.runId);
    const adapter = createWorkerAdapter(leader);
    const session = await this.sessionFor(run, leader);
    const response = session.providerSessionId
      ? await adapter.resumePrompt(
          session,
          [
            "Produce the final summary for the completed multi-agent run.",
            `Goal: ${run.goal}`,
            `Plan: ${JSON.stringify(run.plan)}`,
            `Transcript excerpt: ${JSON.stringify(transcript.slice(-8))}`,
            "Include what was done, who did what, and any remaining risks.",
          ].join("\n\n"),
        )
      : await adapter.runPrompt(
          session,
          [
            "Produce the final summary for the completed multi-agent run.",
            `Goal: ${run.goal}`,
            `Plan: ${JSON.stringify(run.plan)}`,
            `Transcript excerpt: ${JSON.stringify(transcript.slice(-8))}`,
            "Include what was done, who did what, and any remaining risks.",
          ].join("\n\n"),
        );
    this.sessions.set(leader.name, response.session);
    return response.text;
  }

  private pickAgent(category: PlanCategory, suggestedAgent?: string): TeamMemberConfig {
    if (suggestedAgent) {
      const exact = this.loaded.config.team.find((member) => member.name === suggestedAgent);
      if (exact) {
        return exact;
      }
    }
    const routed = this.loaded.config.routing?.[category];
    if (routed) {
      const exact = this.loaded.config.team.find((member) => member.name === routed);
      if (exact) {
        return exact;
      }
    }
    const byRole = this.loaded.config.team.find((member) => member.role === category);
    if (byRole) {
      return byRole;
    }
    return this.loaded.config.team.find((member) => member.name !== this.loaded.config.leader) ?? this.leader();
  }

  private member(name: string): TeamMemberConfig {
    const match = this.loaded.config.team.find((entry) => entry.name === name);
    if (!match) {
      throw new Error(`Unknown team member ${name}`);
    }
    return match;
  }

  private async sessionFor(run: TeamRun, member: TeamMemberConfig): Promise<WorkerSession> {
    const existing = this.sessions.get(member.name);
    if (existing) {
      return existing;
    }
    const adapter = createWorkerAdapter(member);
    const session = await adapter.startSession({
      runId: run.runId,
      member,
      providerCommand: providerConfigFor(this.loaded, member),
      cwd: this.loaded.cwd,
    });
    this.sessions.set(member.name, session);
    return session;
  }
}
