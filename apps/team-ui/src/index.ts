import { join } from "node:path";
import { existsSync } from "node:fs";
import blessed from "blessed";
import { TalkClient } from "@talk/client/src/index.ts";
import { TeamOrchestrator, type TeamEvent } from "@talk/orchestrator/src/index.ts";
import { loadTalkTeamConfig, createSampleTalkConfig } from "@talk/team-config/src/index.ts";

const repoRoot = new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
const brokerEntry = join(repoRoot, "apps/broker/src/index.ts");
const uiLogPath = join(process.cwd(), ".talk-team", "logs", "team-ui.log");

type UiMessage = {
  who: "system" | "user" | "leader" | "worker" | "error";
  title: string;
  body: string;
  at: string;
};

const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function nowLabel() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

async function appendUiLog(text: string): Promise<void> {
  const previous = (await Bun.file(uiLogPath).exists()) ? await Bun.file(uiLogPath).text() : "";
  const next = previous ? `${previous}\n${text}` : text;
  await Bun.write(uiLogPath, next);
}

async function ensureBroker(): Promise<void> {
  const client = new TalkClient();
  try {
    await client.status();
    return;
  } catch {
    Bun.spawn(["bun", "run", brokerEntry], {
      cwd: repoRoot,
      stdout: "ignore",
      stderr: "ignore",
      stdin: "ignore",
      detached: true,
    });
    for (let index = 0; index < 20; index += 1) {
      await Bun.sleep(250);
      try {
        await client.status();
        return;
      } catch {
        // wait
      }
    }
    throw new Error("Broker failed to start");
  }
}

async function initConfig() {
  const target = join(process.cwd(), "talk-config.json");
  if (existsSync(target)) {
    throw new Error(`talk-config.json already exists at ${target}`);
  }
  await Bun.write(target, `${JSON.stringify(createSampleTalkConfig(), null, 2)}\n`);
  console.log(target);
}

async function validateConfig() {
  const loaded = await loadTalkTeamConfig();
  console.log(
    JSON.stringify(
      {
        configPath: loaded.configPath,
        agentsPath: loaded.agentsPath,
        cwd: loaded.cwd,
        config: loaded.config,
      },
      null,
      2,
    ),
  );
}

async function doctor() {
  const result: Record<string, unknown> = {};
  try {
    await ensureBroker();
    result.broker = "ok";
  } catch (error) {
    result.broker = error instanceof Error ? error.message : String(error);
  }

  try {
    const loaded = await loadTalkTeamConfig();
    result.config = {
      path: loaded.configPath,
      agentsPath: loaded.agentsPath ?? null,
      leader: loaded.config.leader,
      teamSize: loaded.config.team.length,
    };
  } catch (error) {
    result.config = error instanceof Error ? error.message : String(error);
  }

  const commands = ["codex", "claude", "bun"];
  result.commands = Object.fromEntries(
    await Promise.all(
      commands.map(async (command) => {
        const proc = Bun.spawn(["which", command], {
          stdout: "pipe",
          stderr: "ignore",
        });
        const output = await new Response(proc.stdout).text();
        return [command, output.trim() || "missing"];
      }),
    ),
  );
  console.log(JSON.stringify(result, null, 2));
}

function colorFor(who: UiMessage["who"]) {
  switch (who) {
    case "user":
      return "#5ab8ff";
    case "leader":
      return "#f7ca68";
    case "worker":
      return "#57db8c";
    case "error":
      return "#ff6b6b";
    default:
      return "#9aa6c9";
  }
}

function launchTeamUi() {
  const screen = blessed.screen({
    smartCSR: true,
    title: "talk team",
    fullUnicode: true,
  });

  let status = "booting";
  let shuttingDown = false;
  let busy = false;
  let spinnerIndex = 0;
  let spinnerTimer: Timer | undefined;
  const messages: UiMessage[] = [];
  const agentLines: string[] = [];
  const configLines: string[] = [];
  const planLines: string[] = [];
  const recentLines: string[] = [];

  const header = blessed.box({
    parent: screen,
    top: 0,
    left: 0,
    width: "100%",
    height: 3,
    tags: true,
    style: {
      fg: "#e7ecff",
      bg: "#101522",
    },
  });

  const transcript = blessed.box({
    parent: screen,
    top: 3,
    left: 0,
    width: "68%",
    height: "100%-7",
    tags: true,
    scrollable: true,
    alwaysScroll: true,
    mouse: true,
    keys: true,
    wrap: true,
    style: {
      fg: "#e7ecff",
    },
  });

  const sidebar = blessed.box({
    parent: screen,
    top: 3,
    left: "68%",
    width: "32%",
    height: "100%-7",
    tags: true,
    scrollable: true,
    mouse: true,
    wrap: true,
    style: {
      fg: "#d7e0ff",
    },
  });

  const input = blessed.textarea({
    parent: screen,
    bottom: 2,
    left: 0,
    width: "100%",
    height: 3,
    border: "line",
    inputOnFocus: true,
    mouse: true,
    keys: true,
    vi: false,
    style: {
      fg: "#eef3ff",
      bg: "#101522",
      border: { fg: "#425071" },
    },
  });

  const footer = blessed.box({
    parent: screen,
    bottom: 0,
    left: 0,
    width: "100%",
    height: 2,
    tags: true,
    style: {
      fg: "#8fa0c7",
      bg: "#101522",
    },
  });

  function pushMessage(message: UiMessage) {
    messages.push(message);
    if (messages.length > 120) {
      messages.shift();
    }
  }

  function formatBody(body: string) {
    const cleaned = body
      .replace(/\r\n/g, "\n")
      .replace(/\t/g, "  ")
      .replace(/[{}]/g, "")
      .trim();
    return cleaned || "(no output)";
  }

  function beginInput() {
    input.focus();
    input.readInput(() => undefined);
  }

  function render() {
    header.setContent(` {bold}talk team{/bold}`);

    transcript.setContent(
      messages
        .map((entry) => {
          const color = colorFor(entry.who);
          return [
            `{${color}-fg}{bold}${entry.title}{/bold}{/${color}-fg}  {gray-fg}${entry.at}{/gray-fg}`,
            `{${color}-fg}${formatBody(entry.body)}{/${color}-fg}`,
            "",
          ].join("\n");
        })
        .join("\n"),
    );
    transcript.setScrollPerc(100);

    sidebar.setContent(
      [
        "{bold}Team{/bold}",
        ...agentLines,
        "",
        "{bold}Config{/bold}",
        ...configLines,
        "",
        "{bold}Plan{/bold}",
        ...planLines,
        "",
        "{bold}Recent{/bold}",
        ...recentLines,
      ].join("\n"),
    );

    const indicator = busy ? spinnerFrames[spinnerIndex] : "•";
    footer.setContent(
      ` ${indicator}  ${status}  |  {gray-fg}Enter{/gray-fg} run  |  {gray-fg}Ctrl+L{/gray-fg} redraw  |  {gray-fg}Ctrl+C{/gray-fg} quit `,
    );
    screen.render();
  }

  void (async () => {
    try {
      await ensureBroker();
      const loaded = await loadTalkTeamConfig();
      const orchestrator = new TeamOrchestrator(loaded);
      await orchestrator.initializePeers();

      agentLines.splice(
        0,
        agentLines.length,
        ...loaded.config.team.map((member) => `${member.name}  ${member.provider}  ${member.role}`),
      );
      configLines.splice(
        0,
        configLines.length,
        `leader  ${loaded.config.leader}`,
        `write   ${loaded.config.defaults?.writeStrategy ?? "serialized"}`,
        `autoTest ${loaded.config.defaults?.autoTest ? "on" : "off"}`,
        ...loaded.config.team.map((member) => `${member.name}: ${member.model}`),
      );
      pushMessage({
        who: "system",
        title: "System",
        body: `Loaded ${loaded.config.team.length} agents from ${loaded.configPath}.`,
        at: nowLabel(),
      });
      if (loaded.agentsPath) {
        pushMessage({
          who: "system",
          title: "Guidance",
          body: `Using advisory guidance from ${loaded.agentsPath}.`,
          at: nowLabel(),
        });
      }
      status = `leader ${loaded.config.leader}`;
      spinnerTimer = setInterval(() => {
        if (busy) {
          spinnerIndex = (spinnerIndex + 1) % spinnerFrames.length;
          render();
        }
      }, 100);

      async function handleEvent(event: TeamEvent) {
        switch (event.type) {
          case "run-started":
            status = "planning";
            busy = true;
            pushMessage({
              who: "leader",
              title: "Leader",
              body: `Started run ${event.run.runId} for goal: ${event.run.goal}`,
              at: nowLabel(),
            });
            break;
          case "status":
            recentLines.unshift(`${nowLabel()} ${event.title}: ${event.body}`);
            recentLines.splice(12);
            break;
          case "plan":
            status = "running";
            busy = true;
            planLines.splice(
              0,
              planLines.length,
              ...event.plan.map((step) => `${step.state.padEnd(9)} ${step.owner ?? "?"}  ${step.title}`),
            );
            pushMessage({
              who: "leader",
              title: "Plan",
              body: `${event.summary}\n\n${event.plan.map((step, index) => `${index + 1}. ${step.title} -> ${step.owner ?? "?"}`).join("\n")}`,
              at: nowLabel(),
            });
            break;
          case "assignment":
            busy = true;
            recentLines.unshift(`${nowLabel()} ${event.assignment.agentName} -> ${event.assignment.intent}`);
            recentLines.splice(12);
            pushMessage({
              who: "worker",
              title: event.assignment.agentName,
              body: event.body,
              at: nowLabel(),
            });
            break;
          case "worker-stream": {
            busy = true;
            const body =
              event.event.kind === "message"
                ? event.event.text
                : event.event.kind === "command"
                  ? `${event.event.status === "in_progress" ? "running" : event.event.status} ${event.event.command}`
                  : event.event.kind === "file_change"
                    ? `changed ${event.event.summary}`
                    : event.event.text;
            recentLines.unshift(`${nowLabel()} ${event.assignment.agentName}: ${body}`);
            recentLines.splice(12);
            if (event.event.kind === "message") {
              pushMessage({
                who: "worker",
                title: `${event.assignment.agentName} step`,
                body,
                at: nowLabel(),
              });
            }
            break;
          }
          case "worker-result":
            busy = true;
            pushMessage({
              who: "worker",
              title: event.assignment.agentName,
              body: event.result.text,
              at: nowLabel(),
            });
            break;
          case "run-finished":
            status = event.run.status;
            busy = false;
            pushMessage({
              who: "leader",
              title: "Final",
              body: event.summary,
              at: nowLabel(),
            });
            break;
          case "error":
            status = "blocked";
            busy = false;
            pushMessage({
              who: "error",
              title: "Error",
              body: event.message,
              at: nowLabel(),
            });
            await appendUiLog(`[${new Date().toISOString()}] ${event.message}`);
            break;
        }
        render();
      }

      input.key("enter", async () => {
        const value = input.getValue();
        const goal = value.trim();
        input.clearValue();
        if (!goal) {
          render();
          beginInput();
          return;
        }
        pushMessage({
          who: "user",
          title: "You",
          body: goal,
          at: nowLabel(),
        });
        busy = true;
        status = "planning";
        render();
        try {
          await orchestrator.runGoal(goal, handleEvent);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          await appendUiLog(`[${new Date().toISOString()}] ${message}`);
          pushMessage({
            who: "error",
            title: "Error",
            body: `${message}\nUI log: ${uiLogPath}`,
            at: nowLabel(),
          });
          status = "failed";
          busy = false;
          render();
        }
        beginInput();
      });

      const shutdown = async () => {
        if (shuttingDown) {
          return;
        }
        shuttingDown = true;
        status = "shutting down";
        busy = false;
        if (spinnerTimer) {
          clearInterval(spinnerTimer);
        }
        render();
        await orchestrator.shutdownPeers();
        screen.destroy();
        process.exit(0);
      };

      process.on("SIGINT", () => void shutdown());
      process.on("SIGTERM", () => void shutdown());
      screen.key(["C-c"], () => void shutdown());
      input.key(["C-c"], () => void shutdown());
      screen.program.key(["C-c"], () => void shutdown());
      screen.key(["C-l"], () => render());

      render();
      beginInput();
    } catch (error) {
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      await appendUiLog(`[${new Date().toISOString()}] boot failure\n${message}`);
      pushMessage({
        who: "error",
        title: "Boot Error",
        body: `${error instanceof Error ? error.message : String(error)}\nUI log: ${uiLogPath}`,
        at: nowLabel(),
      });
      status = "failed";
      render();
    }
  })();
}

async function main() {
  const [command] = process.argv.slice(2);
  switch (command) {
    case "init":
      await initConfig();
      return;
    case "validate-config":
      await validateConfig();
      return;
    case "doctor":
      await doctor();
      return;
    case undefined:
    case "ui":
      launchTeamUi();
      return;
    default:
      throw new Error(`Unknown team command: ${command}`);
  }
}

await main();
