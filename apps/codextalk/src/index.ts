import blessed from "blessed";
import { TalkClient } from "@talk/client/src/index.ts";
import { resolveTalkHost, resolveTalkPort } from "@talk/protocol/src/index.ts";

type ChatRole = "system" | "you" | "codex" | "claude";

type ChatEntry = {
  role: ChatRole;
  text: string;
  at: string;
  title?: string;
};

type ActivityEntry = {
  text: string;
  at: string;
};

type TalkEventLike = Record<string, unknown>;

const client = new TalkClient();
const peerId = Bun.env.TALK_PEER_ID ?? `codex_${crypto.randomUUID()}`;
const autoReplyEnabled = (Bun.env.CODEXTALK_AUTO_REPLY ?? "1") !== "0";
const repoRoot = new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
const codexMcpEntry = `${repoRoot}/adapters/codex-mcp/src/index.ts`;
const brokerEntry = `${repoRoot}/apps/broker/src/index.ts`;
const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const heartbeatCapabilities = [
  "can_message",
  "can_send_artifact.text_snippet",
  "can_send_artifact.patch_unified",
  "can_send_artifact.command_result",
  "can_update_status",
  "can_join_thread",
];

let codexSessionId: string | undefined;
let since: string | undefined;
const deliveredEventIds = new Set<string>();
const autoReplyQueue: TalkEventLike[] = [];

const chatEntries: ChatEntry[] = [];
const activityEntries: ActivityEntry[] = [];

let busy = false;
let spinnerIndex = 0;
let mode = autoReplyEnabled ? "Auto-reply armed" : "Observe only";
let pendingAutoReplies = 0;
let pollTimer: Timer | undefined;
let spinnerTimer: Timer | undefined;
let heartbeatTimer: Timer | undefined;
let shuttingDown = false;

const screen = blessed.screen({
  smartCSR: true,
  title: "codextalk",
  fullUnicode: true,
});

const header = blessed.box({
  parent: screen,
  top: 0,
  left: 0,
  width: "100%",
  height: 3,
  tags: true,
  style: {
    fg: "#dbe7ff",
    bg: "#101522",
  },
});

const chatBox = blessed.box({
  parent: screen,
  top: 3,
  left: 0,
  width: "74%",
  height: "100%-10",
  tags: true,
  keys: true,
  mouse: true,
  scrollable: true,
  alwaysScroll: true,
  scrollbar: {
    ch: " ",
  },
  style: {
    fg: "#d9e2ff",
  },
});

const historyBox = blessed.box({
  parent: screen,
  top: 3,
  left: "74%",
  width: "26%",
  height: "100%-10",
  tags: true,
  scrollable: true,
  mouse: true,
  style: {
    fg: "#d9e2ff",
  },
});

const input = blessed.textbox({
  parent: screen,
  bottom: 2,
  left: 0,
  width: "100%",
  height: 4,
  tags: true,
  border: "line",
  inputOnFocus: true,
  keys: true,
  mouse: true,
  style: {
    border: { fg: "#5f6c8f" },
    fg: "#e7ecff",
    bg: "#0f1421",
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
    fg: "#93a4d1",
    bg: "#101522",
  },
});

function nowLabel() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function addChat(role: ChatRole, text: string) {
  chatEntries.push({ role, text, at: nowLabel() });
  render();
}

function addActivity(text: string) {
  activityEntries.unshift({ text, at: nowLabel() });
  activityEntries.splice(16);
  render();
}

function roleColor(role: ChatRole) {
  switch (role) {
    case "you":
      return "#56c2ff";
    case "codex":
      return "#46d98f";
    case "claude":
      return "#ff9966";
    default:
      return "#9aa6c9";
  }
}

function roleAccent(role: ChatRole) {
  return roleColor(role);
}

function roleLabel(role: ChatRole) {
  switch (role) {
    case "you":
      return "You";
    case "codex":
      return "Codex";
    case "claude":
      return "Claude";
    default:
      return "System";
  }
}

function escapeTags(text: string) {
  return text.replace(/[{}]/g, "");
}

function wrapText(text: string, width: number): string[] {
  const lines: string[] = [];
  const rawLines = text.split("\n");

  for (const rawLine of rawLines) {
    const words = rawLine.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }

    let current = "";
    for (const word of words) {
      const next = current ? `${current} ${word}` : word;
      if (next.length > width && current) {
        lines.push(current);
        current = word;
      } else {
        current = next;
      }
    }
    if (current) {
      lines.push(current);
    }
  }

  return lines;
}

function padLine(text: string, width: number) {
  const clean = escapeTags(text);
  if (clean.length >= width) {
    return clean.slice(0, width);
  }
  return clean + " ".repeat(width - clean.length);
}

function formatCard(entry: ChatEntry) {
  const innerWidth = Math.max(32, screen.width ? Number(screen.width) - 18 : 84);
  const accent = roleAccent(entry.role);
  const label = roleLabel(entry.role);
  const wrapped = wrapText(entry.text, innerWidth);
  const headerLine = `{bold}{${accent}-fg}${label}{/${accent}-fg}{/bold}  {#b8c0da-fg}${entry.at}{/#b8c0da-fg}`;
  const bodyLines = wrapped.length > 0 ? wrapped : [""];
  const renderedBody = bodyLines
    .map((line) => `{${accent}-fg}${padLine(line, innerWidth)}{/${accent}-fg}`)
    .join("\n");

  return [
    headerLine,
    renderedBody,
  ].join("\n");
}

function typingLabel() {
  const dots = ".".repeat((spinnerIndex % 3) + 1);
  return busy ? `typing${dots}` : "idle";
}

function summarizeEvent(event: TalkEventLike): string {
  const kind = String(event.kind ?? "event");
  const fromPeerId = String(event.fromPeerId ?? "unknown");
  const handoff = event.handoff as Record<string, unknown> | undefined;
  const body = typeof event.body === "string" ? event.body : "";

  if (kind === "handoff" && handoff) {
    const title = typeof handoff.title === "string" ? handoff.title : "New handoff";
    return `handoff from ${fromPeerId}: ${title}`;
  }

  if (kind === "status_update" && handoff) {
    const title = typeof handoff.title === "string" ? handoff.title : "handoff";
    const status = typeof handoff.status === "string" ? handoff.status : "updated";
    return `status from ${fromPeerId}: ${title} -> ${status}`;
  }

  return `${kind} from ${fromPeerId}${body ? `: ${body}` : ""}`;
}

function render() {
  const spinner = busy ? spinnerFrames[spinnerIndex % spinnerFrames.length] : "●";
  header.setContent(
    `{bold}codextalk{/bold}  {#8ce6b0-fg}${peerId}{/#8ce6b0-fg}  {#93a4d1-fg}${spinner}{/#93a4d1-fg}  ${mode}  {#ffd27a-fg}${typingLabel()}{/#ffd27a-fg}`,
  );

  chatBox.setContent(chatEntries.map(formatCard).join("\n\n") || "{#93a4d1-fg}No conversation yet.{/#93a4d1-fg}");
  chatBox.setScrollPerc(100);

  historyBox.setContent(
    activityEntries
      .map((entry) => `{bold}${entry.at}{/bold} ${escapeTags(entry.text)}`)
      .join("\n\n") || "{#93a4d1-fg}No activity yet.{/#93a4d1-fg}",
  );

  footer.setContent(
    ` peer ${peerId}  |  ${mode}  |  ${typingLabel()}  |  auto ${autoReplyEnabled ? "on" : "off"}  |  Enter send  |  Ctrl+C quit `,
  );
  screen.render();
}

async function isBrokerAlive(): Promise<boolean> {
  try {
    await client.status();
    return true;
  } catch {
    return false;
  }
}

async function ensureBroker(): Promise<void> {
  if (await isBrokerAlive()) {
    return;
  }

  addActivity(`starting broker on http://${resolveTalkHost()}:${resolveTalkPort()}`);
  const proc = Bun.spawn(["bun", brokerEntry], {
    stdio: ["ignore", "ignore", "inherit"],
    env: process.env,
  });
  proc.unref();

  for (let attempt = 0; attempt < 30; attempt += 1) {
    await Bun.sleep(200);
    if (await isBrokerAlive()) {
      return;
    }
  }

  throw new Error("failed to start broker");
}

async function configureCodexMcp(): Promise<void> {
  await Bun.spawn(["codex", "mcp", "remove", "talk"], {
    stdio: ["ignore", "ignore", "ignore"],
  }).exited;

  const addArgs = ["codex", "mcp", "add", "talk", "--env", `TALK_PEER_ID=${peerId}`];
  addArgs.push("--env", "TALK_DISABLE_UNREGISTER=1");
  if (Bun.env.TALK_HOST) {
    addArgs.push("--env", `TALK_HOST=${Bun.env.TALK_HOST}`);
  }
  if (Bun.env.TALK_PORT) {
    addArgs.push("--env", `TALK_PORT=${Bun.env.TALK_PORT}`);
  }
  if (Bun.env.TALK_DB) {
    addArgs.push("--env", `TALK_DB=${Bun.env.TALK_DB}`);
  }
  addArgs.push("--", "bun", codexMcpEntry);

  const proc = Bun.spawn(addArgs, {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(stderr || stdout || "codex mcp add failed");
  }
}

async function registerWrapperPeer() {
  await client.registerPeer({
    peerId,
    provider: "codex",
    adapterKind: "native-local",
    sessionLabel: Bun.env.TALK_SESSION_LABEL ?? "codextalk",
    workspaceRoot: process.cwd(),
    cwd: process.cwd(),
    summary: Bun.env.TALK_SUMMARY ?? "Codextalk wrapper peer for logic, implementation, and autonomous replies",
    roleHints: (Bun.env.TALK_ROLE_HINTS ?? "logic,refactor").split(",").filter(Boolean),
    capabilities: heartbeatCapabilities,
    status: "online",
  });
}

function buildAutoReplyPrompt(event: TalkEventLike): string {
  const threadId = String(event.threadId ?? "");
  const fromPeerId = String(event.fromPeerId ?? "");
  const kind = String(event.kind ?? "");
  const handoff = event.handoff as Record<string, unknown> | undefined;
  const title = handoff && typeof handoff.title === "string" ? handoff.title : "";

  return [
    `You are Codex peer ${peerId} in the codextalk wrapper.`,
    `A new inbound ${kind} arrived from peer ${fromPeerId} on talk thread ${threadId}.`,
    `Use talk_open_thread for thread ${threadId} to inspect the newest inbound event and respond in that same talk thread.`,
    kind === "handoff"
      ? `This is a handoff${title ? ` titled "${title}"` : ""}. Accept it first with talk_update_handoff_status unless impossible, then send a concise next-step reply.`
      : "This is a direct message. Send a concise, useful reply with talk_send_message in the same thread.",
    "Do not create a new talk thread.",
    "After you respond through talk tools, summarize what you sent in one short paragraph.",
  ].join(" ");
}

async function runCodex(prompt: string, source: "manual" | "auto"): Promise<string> {
  busy = true;
  mode = source === "auto" ? "Auto-reply thinking" : "Responding";
  addActivity(source === "auto" ? "Codex is composing an automatic reply" : "Codex is composing a response");
  render();

  const command = codexSessionId
    ? ["codex", "exec", "resume", "--skip-git-repo-check", "--json", codexSessionId, prompt]
    : ["codex", "exec", "--skip-git-repo-check", "--json", prompt];

  const proc = Bun.spawn(command, {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      TALK_PEER_ID: peerId,
    },
  });

  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;

  let lastMessage = "";
  for (const line of stdout.split("\n").map((value) => value.trim()).filter(Boolean)) {
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      if (event.type === "thread.started" && typeof event.thread_id === "string") {
        codexSessionId = event.thread_id;
      }
      if (event.type === "item.completed") {
        const item = event.item as Record<string, unknown> | undefined;
        if (item?.type === "agent_message" && typeof item.text === "string") {
          lastMessage = item.text;
        }
      }
    } catch {
      // ignore non-json lines
    }
  }

  busy = false;
  mode = autoReplyEnabled ? "Auto-reply armed" : "Observe only";
  render();

  if (code !== 0) {
    throw new Error((stderr || stdout).trim() || `codex exited with ${code}`);
  }

  return lastMessage || "No final Codex message produced.";
}

async function handleManualPrompt(prompt: string) {
  addChat("you", prompt);
  addActivity("manual prompt sent to Codex");
  try {
    const response = await runCodex(prompt, "manual");
    addChat("codex", response);
    addActivity("Codex finished manual turn");
  } catch (error) {
    addChat("system", `Codex failed: ${error instanceof Error ? error.message : String(error)}`);
    addActivity("manual Codex turn failed");
  }
}

async function processAutoReplyQueue() {
  if (busy || autoReplyQueue.length === 0 || !autoReplyEnabled) {
    return;
  }

  const event = autoReplyQueue.shift()!;
  pendingAutoReplies = autoReplyQueue.length;
  render();

  try {
    const response = await runCodex(buildAutoReplyPrompt(event), "auto");
    addChat("codex", response);
    addActivity("auto-reply finished");
  } catch (error) {
    addChat("system", `Auto-reply failed: ${error instanceof Error ? error.message : String(error)}`);
    addActivity("auto-reply failed");
  } finally {
    pendingAutoReplies = autoReplyQueue.length;
    render();
    if (autoReplyQueue.length > 0) {
      void processAutoReplyQueue();
    }
  }
}

function recordIncomingEvent(event: TalkEventLike) {
  const kind = String(event.kind ?? "");
  const fromPeerId = String(event.fromPeerId ?? "");
  const handoff = event.handoff as Record<string, unknown> | undefined;
  const body = typeof event.body === "string" ? event.body : "";

  addActivity(`inbox: ${summarizeEvent(event)}`);

  if (kind === "handoff" && handoff) {
    const title = typeof handoff.title === "string" ? handoff.title : "Untitled handoff";
    const goal = typeof handoff.goal === "string" ? handoff.goal : "";
    addChat("claude", `${fromPeerId} sent a handoff: ${title}${goal ? `\nGoal: ${goal}` : ""}`);
  } else {
    addChat("claude", `${fromPeerId}: ${body || summarizeEvent(event)}`);
  }

  if (autoReplyEnabled && (kind === "message" || kind === "handoff")) {
    autoReplyQueue.push(event);
    pendingAutoReplies = autoReplyQueue.length;
    addActivity(`queued auto-reply for ${fromPeerId}`);
    void processAutoReplyQueue();
  }
}

async function primeInboxCursor() {
  const inbox = await client.getInbox(peerId);
  for (const event of inbox.events as TalkEventLike[]) {
    const eventId = String(event.eventId ?? "");
    const createdAt = String(event.createdAt ?? "");
    if (eventId) {
      deliveredEventIds.add(eventId);
    }
    if (createdAt) {
      since = createdAt;
    }
  }
}

async function pollInbox() {
  try {
    const inbox = await client.getInbox(peerId, since);
    for (const event of inbox.events as TalkEventLike[]) {
      const eventId = String(event.eventId ?? "");
      if (!eventId || deliveredEventIds.has(eventId)) {
        continue;
      }
      deliveredEventIds.add(eventId);
      since = String(event.createdAt ?? since ?? "");
      recordIncomingEvent(event);
    }
  } catch (error) {
    addActivity(`poll failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function setupKeys() {
  screen.key(["C-c", "q"], async () => {
    await shutdown();
  });

  screen.key(["C-r"], () => {
    mode = autoReplyEnabled ? "Auto-reply armed" : "Observe only";
    addActivity("toggle requires restart; use CODEXTALK_AUTO_REPLY=0 or =1 before launch");
  });

  screen.key(["C-l"], () => render());

  input.on("submit", async (value) => {
    const prompt = value.trim();
    input.clearValue();
    screen.render();
    if (!prompt) {
      input.focus();
      return;
    }
    await handleManualPrompt(prompt);
    input.focus();
  });
}

async function shutdown() {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  if (pollTimer) {
    clearInterval(pollTimer);
  }
  if (spinnerTimer) {
    clearInterval(spinnerTimer);
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
  }
  await client.unregisterPeer(peerId).catch(() => undefined);
  screen.destroy();
  process.exit(0);
}

async function boot() {
  render();
  addChat("system", "Booting codextalk wrapper...");
  addActivity(`peer ${peerId}`);
  await ensureBroker();
  await configureCodexMcp();
  await registerWrapperPeer();
  await primeInboxCursor();
  addChat(
    "system",
    "codextalk is ready. Type directly into the composer below. Incoming Claude events appear here and can trigger auto-reply.",
  );
  addActivity("Codex MCP configured");
  addActivity("Codextalk peer registered");

  pollTimer = setInterval(() => {
    void pollInbox();
  }, 1000);

  heartbeatTimer = setInterval(() => {
    void client.heartbeat(peerId).catch(async (error) => {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("Unknown peer")) {
        await registerWrapperPeer().catch(() => undefined);
        addActivity("peer registration refreshed");
        return;
      }
      addActivity(`heartbeat failed: ${message}`);
    });
  }, 10_000);

  spinnerTimer = setInterval(() => {
    if (busy) {
      spinnerIndex = (spinnerIndex + 1) % spinnerFrames.length;
      render();
    }
  }, 90);

  setupKeys();
  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
  input.focus();
  render();
}

boot().catch(async (error) => {
  addChat("system", `Startup failed: ${error instanceof Error ? error.message : String(error)}`);
  addActivity("startup failed");
  render();
});
