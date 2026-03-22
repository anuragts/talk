# Talk Team Plan: Config-Driven Multi-Agent Orchestrator UI on Top of Talk

## Summary

Add a new orchestrator layer to `talk` that turns the project from “peer messaging between visible assistant sessions” into “a team runtime for hidden multi-provider agents.”

This new feature should not replace the current broker/protocol foundation. Instead:

- `talk` remains the local peer transport and event ledger
- a new `talk team` orchestrator UI becomes the primary multi-agent interface
- the orchestrator launches hidden Codex and Claude worker sessions as subprocesses
- a config-driven leader agent plans, routes, sequences, validates, and synthesizes work
- users interact with one TUI “like Claude,” while provider workers stay hidden by default

The first canonical workflow is:

1. user opens the `talk team` UI in a project
2. the UI loads `talk-config.json` plus optional `AGENTS.md`
3. the configured leader agent creates an internal plan
4. the leader decomposes work and routes sub-tasks to Codex/Claude workers based on team config and optional routing rules
5. worker sessions perform implementation/testing/review in a serialized-write model
6. the leader validates results and continues automatically
7. the UI shows progress, transcripts, assignments, current agent states, and final summary

## Product Goal

Provide a single project-local orchestrator that can use multiple AI providers as specialized teammates to complete a real software task end-to-end.

Target user experience:

- one orchestrator UI instead of separate Codex/Claude terminals
- hidden provider workers managed by the orchestrator
- team behavior defined by project config
- leader decides plan and routing automatically
- users can type big goals like “build me a Python app” and the team executes them

## Non-Goals for v1

- remote or multi-machine orchestration
- arbitrary plugin ecosystem for workers
- concurrent writes to the same workspace
- fully autonomous unrestricted execution without orchestration checkpoints
- replacing the current broker protocol
- deep IDE/editor embedding beyond terminal UI

## Current Repo Grounding

Existing foundation already provides useful substrate:

- broker with peer/thread/event/handoff persistence
- provider MCP adapters
- Codex wrapper TUI
- local transport and typed client/storage layers

This new feature should build on that rather than duplicating broker/storage concepts.

Important implication:
The current wrapper UI should not be the main implementation target. It is too Codex-specific. A new top-level orchestrator UI should be introduced.

## Product Shape

### 1. New entrypoint

Add a new primary entrypoint such as:

- `talk team`

This launches the orchestrator TUI.

It should become the main interface for multi-agent work, while current `codextalk` and direct peer wrappers remain lower-level or legacy tools.

### 2. Hidden workers

The orchestrator manages provider workers as invisible subprocesses.

For v1:

- Codex workers are driven through `codex exec` and `codex exec resume`
- Claude workers are driven through the closest equivalent CLI subprocess mode available in the user environment
- workers are hidden by default
- all worker activity is surfaced inside the orchestrator UI as structured transcript/events

### 3. Leader-driven execution

The leader is chosen from `talk-config.json`.

The leader:

- reads team config
- reads optional `AGENTS.md`
- builds an internal plan
- decomposes tasks into units
- assigns units to workers
- validates worker outputs
- decides when testing/review is needed
- approves serialized writes before the next write phase
- synthesizes final result summary

User does not need to manually approve each sub-step in v1 unless the run is blocked.

## Configuration Model

### 1. `talk-config.json`

This is the authoritative config file for team orchestration in the current working project.

Default lookup:

- current working directory
- optionally upward search to repo root if desired, but v1 should pick one behavior and document it
- recommended: search upward to the nearest git root or first `talk-config.json`

Suggested schema:

```json
{
  "version": 1,
  "leader": "tech-lead",
  "team": [
    {
      "name": "tech-lead",
      "provider": "codex",
      "model": "gpt-5.4-high",
      "role": "leader",
      "summary": "Plans, routes, validates, synthesizes"
    },
    {
      "name": "ui-specialist",
      "provider": "claude-code",
      "model": "sonnet-4.6",
      "role": "ui"
    },
    {
      "name": "logic-specialist",
      "provider": "codex",
      "model": "gpt-5.4-high",
      "role": "logic"
    }
  ],
  "routing": {
    "ui": "ui-specialist",
    "frontend": "ui-specialist",
    "logic": "logic-specialist",
    "backend": "logic-specialist",
    "tests": "logic-specialist"
  },
  "defaults": {
    "autoTest": true,
    "writeStrategy": "serialized",
    "maxConcurrentNonWriters": 3
  },
  "providers": {
    "codex": {
      "command": "codex"
    },
    "claude-code": {
      "command": "claude"
    }
  }
}
```

### 2. `AGENTS.md`

`AGENTS.md` should be advisory, not authoritative.

Use it for:

- model-fit guidance
- role heuristics
- provider-specific strengths
- project workflow hints

Examples of advisory use:

- “Claude is better for UI polish”
- “Codex is preferred for data-layer refactors”
- “Use reviewer agent for final diff review”

Precedence:

1. `talk-config.json`
2. `AGENTS.md`
3. built-in defaults

### 3. Optional explicit task routing

Support optional static routing rules in config, but allow leader override with recorded reasoning.

Behavior:

- leader should prefer configured routes
- if overriding, it must record why in run transcript
- strict static routing is not the default

## New Public Interfaces / Types

These should be introduced clearly because they define the orchestrator contract.

### 1. Team config types

```ts
type TalkTeamConfig = {
  version: 1;
  leader: string;
  team: TeamMemberConfig[];
  routing?: Record<string, string>;
  defaults?: {
    autoTest?: boolean;
    writeStrategy?: "serialized";
    maxConcurrentNonWriters?: number;
  };
  providers?: Record<string, ProviderCommandConfig>;
};

type TeamMemberConfig = {
  name: string;
  provider: "codex" | "claude-code" | string;
  model: string;
  role: string;
  summary?: string;
  capabilities?: string[];
};

type ProviderCommandConfig = {
  command: string;
  args?: string[];
  env?: Record<string, string>;
};
```

### 2. Orchestrator runtime types

```ts
type TeamRun = {
  runId: string;
  goal: string;
  status: "planning" | "running" | "blocked" | "completed" | "failed" | "cancelled";
  leader: string;
  plan: RunPlanStep[];
  activeAssignments: Assignment[];
  transcriptPath?: string;
};

type RunPlanStep = {
  stepId: string;
  title: string;
  description: string;
  owner?: string;
  state: "pending" | "running" | "completed" | "blocked" | "failed";
};

type Assignment = {
  assignmentId: string;
  agentName: string;
  intent: string;
  threadId?: string;
  state: "queued" | "running" | "completed" | "failed";
  writeAccess: boolean;
};
```

### 3. Worker adapter interface

```ts
interface WorkerAdapter {
  startSession(config: WorkerLaunchConfig): Promise<WorkerSession>;
  runPrompt(session: WorkerSession, prompt: string): Promise<WorkerResult>;
  resumePrompt(session: WorkerSession, prompt: string): Promise<WorkerResult>;
  stopSession(session: WorkerSession): Promise<void>;
}
```

### 4. UI-facing state model

```ts
type TeamUiState = {
  config: TalkTeamConfig;
  run?: TeamRun;
  messages: UiMessage[];
  agents: UiAgentState[];
  activity: UiActivityEvent[];
};
```

## Architecture

### 1. New subsystem layout

Recommended additions:

- `apps/team-ui`
- `packages/team-config`
- `packages/orchestrator`
- `packages/worker-adapters`
- `packages/run-store`

Responsibilities:

- `team-config`
  - load and validate `talk-config.json`
  - parse optional `AGENTS.md`
  - merge config and guidance

- `orchestrator`
  - leader workflow
  - planning
  - task decomposition
  - routing
  - sequencing
  - validation
  - write lock management

- `worker-adapters`
  - Codex subprocess adapter
  - Claude subprocess adapter
  - common worker session/result interfaces

- `run-store`
  - persist run metadata, transcript, plan, assignment records
  - optionally backed by local files first, not broker tables

- `team-ui`
  - full-screen TUI
  - user prompt entry
  - run timeline
  - agent status
  - assignment feed
  - transcript panel
  - animated progress states

### 2. Relationship to broker

Use the existing broker as event transport and durable thread/event store between orchestrator and workers.

Recommended pattern:

- orchestrator registers leader and worker peers in broker
- each assignment maps to a thread or handoff thread
- broker remains source of truth for inter-agent communication history
- run-store adds orchestration-specific metadata beyond broker semantics

This preserves current `talk` concepts while enabling a richer top layer.

## Execution Model

### 1. Worker lifecycle

For v1, worker sessions are CLI subprocesses.

Codex:
- use `codex exec` for first prompt
- use `codex exec resume` for subsequent prompts in same worker session
- parse JSONL events where available

Claude:
- use equivalent resumable CLI subprocess mode if available
- if exact resumable semantics differ, adapt behind the worker interface
- do not expose provider mismatch to the UI layer

### 2. Serialized writes

Only one worker may actively mutate the workspace at a time.

Allowed parallelism in v1:

- planning in leader
- analysis by non-writing agents
- testing/review by non-writing agents when they do not mutate the workspace

Not allowed in v1:

- simultaneous mutating work in the same workspace

The leader owns the write lock.

### 3. Leader loop

For a user goal like “build me an app”, leader loop should be:

1. inspect config and advisory guidance
2. inspect repo and current state
3. create internal plan
4. determine work packets
5. assign first writer or analyst
6. receive result
7. validate outcome
8. schedule tests/review if needed
9. schedule next writer
10. continue until done
11. produce final summary and transcript

## UI Design

### 1. Main layout

The UI should be a dedicated full-screen terminal app, not a thin wrapper over existing provider UI.

Recommended layout:

- top header
  - project
  - leader
  - active mode
  - run status

- main left pane
  - conversation with the leader
  - user prompt history
  - leader summaries and decisions

- main right pane
  - team roster with live status
  - assignment queue
  - current active worker
  - write-lock owner

- lower pane/tabs
  - transcript
  - plan
  - files touched
  - test results
  - artifacts/handoffs

- composer/footer
  - user input
  - keybindings
  - animated status

### 2. Interaction model

The user types natural goals into the orchestrator UI.

Examples:

- “Create a Python project for X”
- “Build me an app”
- “Refactor this backend and add tests”
- “Ask Claude to polish the UI after Codex finishes the data layer”

The leader decides whether planning is needed first. In v1, the leader should default to plan-then-execute internally without asking the user unless blocked.

### 3. Visual language

Avoid a generic utilitarian terminal layout.

Use:

- strong identity for each provider/agent
- deliberate colors and labels
- animated “thinking”, “routing”, and “testing” states
- visible distinction between user, leader, and worker events
- concise but meaningful motion in status changes

## Data Flow

### 1. Startup

1. user launches `talk team`
2. app loads `talk-config.json`
3. app loads optional `AGENTS.md`
4. app validates provider commands and required CLIs
5. app starts/ensures broker
6. app registers orchestrator leader peer
7. app initializes run-store

### 2. New run

1. user enters goal
2. orchestrator creates `TeamRun`
3. leader plans internally
4. UI shows plan forming
5. assignments are created
6. worker sessions start on demand
7. broker threads/handoffs are created for assignment history
8. results stream back into orchestrator
9. leader synthesizes next actions

### 3. Completion

1. leader confirms acceptance criteria met
2. tests/review run if configured
3. final summary is shown in UI
4. transcript and run metadata are persisted
5. worker sessions are torn down or retained for session continuity depending on UI mode

## Config and File Discovery Rules

### 1. `talk-config.json`

Recommended discovery:

- start at cwd
- search upward until git root
- use first found
- if none found, show a guided empty-state UI with sample config

### 2. `AGENTS.md`

Recommended discovery:

- same directory scope as config search
- nearest applicable file wins
- if multiple exist, nearest project-level file only in v1

### 3. Missing files

Behavior:

- missing `talk-config.json`: block team mode with a setup screen
- missing `AGENTS.md`: proceed without it

## Safety / Constraints

### 1. Full autonomy within orchestrator

You chose “full autonomy” rather than human checkpoints.

That means the orchestrator may continue through the plan automatically, but it must still enforce internal safety:

- serialized write lock
- leader validation before next write phase
- bounded concurrency
- clear failure/blocked states

### 2. Workspace mutation policy

V1 default:

- one active writer
- non-writers can inspect, test, or review
- orchestrator records all write phases in transcript

### 3. Failure handling

If a worker fails:

- mark assignment failed
- surface provider stderr/summary in transcript
- let leader reassign, retry, or block run
- record the reason in plan history

## CLI Additions

Add a new family of commands:

- `talk team`
  - launch orchestrator TUI

- `talk team validate-config`
  - validate `talk-config.json` and print normalized config

- `talk team init`
  - create starter `talk-config.json`

- `talk team doctor`
  - check required CLIs, config, broker, and provider launchability

Optional later:

- `talk team resume <run-id>`
- `talk team runs`

## Testing and Validation

### Unit tests

- config parsing and schema validation
- config precedence over `AGENTS.md`
- routing rule selection and override logging
- serialized write-lock behavior
- worker adapter command construction
- run-state transitions

### Integration tests

- load project config and advisory file
- spawn fake worker adapters and complete a run
- leader routing across configured roles
- worker failure and reassignment
- write-lock enforcement
- transcript persistence
- broker thread/handoff linkage for assignments

### End-to-end scenarios

1. Project has `talk-config.json` with leader + ui + logic agents
2. User enters “Create a Python project with tests”
3. Leader plans work
4. Logic agent implements scaffold
5. Test agent validates
6. Leader sees failure, reassigns fix
7. Final summary and transcript are shown

8. User enters “Build me an app”
9. Leader decomposes frontend/backend/test tasks
10. Claude-oriented UI worker handles UI tasks
11. Codex-oriented logic worker handles implementation tasks
12. Writes occur one at a time
13. Leader validates and completes

14. Config routing says `ui -> claude`
15. Leader overrides once due to explicit reasoning
16. Transcript records the override reason

17. Missing `talk-config.json`
18. UI shows setup/init flow instead of failing obscurely

## Migration / Compatibility

### 1. Existing peer tools remain

Do not remove:

- broker
- protocol
- peer CLI
- current MCP adapters

### 2. New orchestration is additive

This should be an additive mode of the project, not a destructive rewrite.

### 3. Existing `codextalk`

`codextalk` should remain temporarily, but it is no longer the strategic main path once `talk team` exists.

It can later become:
- deprecated
- redirected to `talk team` with a codex-biased profile
- or kept as a lower-level single-provider wrapper

## Documentation to add

- `docs/team-orchestrator.md`
- `docs/talk-config.md`
- `docs/agents-guidance.md`
- `docs/worker-adapters.md`
- `docs/team-ui.md`

## Assumptions and Defaults Chosen

- This is a new orchestrator layer on top of `talk`, not a replacement for the broker/protocol.
- The primary UX is a new dedicated orchestrator TUI, not a one-shot CLI command.
- Worker sessions are hidden subprocesses driven by provider CLIs.
- The leader is selected from `talk-config.json`.
- `talk-config.json` is authoritative; `AGENTS.md` is advisory.
- Serialized workspace writes are mandatory in v1.
- Optional routing rules exist, but the leader may override them with recorded reasoning.
- The orchestrator defaults to internal plan-then-execute behavior.
- Results should include code changes, transcript, and summary.
- Full autonomy is allowed inside the orchestrator, but leader validation gates the next write phase.
