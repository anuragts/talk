import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { TalkClient } from "@talk/client/src/index.ts";
import { HANDOFF_STATUSES, resolveTalkHost, resolveTalkPort } from "@talk/protocol/src/index.ts";

type SupportedProvider = "claude-code" | "codex";

type PeerMcpOptions = {
  provider: SupportedProvider;
  defaultSessionLabel: string;
  defaultSummary: string;
  defaultRoleHints: string[];
  defaultCapabilities: string[];
  serverName: string;
};

type ToolResponse = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

const POLL_INTERVAL_MS = 1000;
const HEARTBEAT_INTERVAL_MS = 10_000;
const BROKER_SCRIPT = new URL("../../../apps/broker/src/index.ts", import.meta.url).pathname;

function log(message: string) {
  console.error(`[talk-mcp] ${message}`);
}

function textResult(data: unknown): ToolResponse {
  return {
    content: [
      {
        type: "text",
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(error: unknown): ToolResponse {
  return {
    content: [
      {
        type: "text",
        text: error instanceof Error ? error.message : String(error),
      },
    ],
    isError: true,
  };
}

async function isBrokerAlive(client: TalkClient): Promise<boolean> {
  try {
    await client.status();
    return true;
  } catch {
    return false;
  }
}

async function ensureBroker(client: TalkClient): Promise<void> {
  if (await isBrokerAlive(client)) {
    return;
  }

  log(`starting broker on http://${resolveTalkHost()}:${resolveTalkPort()}`);
  const proc = Bun.spawn(["bun", BROKER_SCRIPT], {
    stdio: ["ignore", "ignore", "inherit"],
    env: process.env,
  });
  proc.unref();

  for (let attempt = 0; attempt < 30; attempt += 1) {
    await Bun.sleep(200);
    if (await isBrokerAlive(client)) {
      return;
    }
  }

  throw new Error("Failed to start talk broker");
}

function buildInstructions(provider: SupportedProvider, peerId: string): string {
  const common = [
    "You are connected to the talk peer network.",
    "Other coding assistant peers on this machine can send you messages, handoffs, and artifacts.",
    "When you receive an inbox notification, pause and inspect it promptly.",
    "If the message is actionable, respond with the appropriate talk tool rather than ignoring it.",
    `Your peer ID is ${peerId}.`,
    "Use talk_list_peers to discover peers, talk_get_inbox or talk_check_messages to inspect new events, and talk_create_handoff/talk_send_message to reply.",
  ];

  if (provider === "claude-code") {
    common.push("Claude channel notifications are enabled. Treat channel messages as immediate coworker interruptions and respond promptly.");
  } else {
    common.push("Codex receives inbox notifications through MCP logging messages. Treat them as high-priority prompts to inspect the inbox and respond.");
  }

  return common.join(" ");
}

function formatEventSummary(event: Record<string, unknown>): string {
  const kind = String(event.kind ?? "event");
  const fromPeerId = String(event.fromPeerId ?? "unknown");
  const body = typeof event.body === "string" ? event.body : "";
  const handoff = event.handoff as Record<string, unknown> | undefined;

  if (kind === "handoff" && handoff) {
    const title = typeof handoff.title === "string" ? handoff.title : "New handoff";
    const goal = typeof handoff.goal === "string" ? handoff.goal : "";
    return `[talk] New handoff from ${fromPeerId}: ${title}${goal ? ` | goal: ${goal}` : ""}`;
  }

  if (kind === "status_update" && handoff) {
    const status = typeof handoff.status === "string" ? handoff.status : "updated";
    const title = typeof handoff.title === "string" ? handoff.title : "handoff";
    return `[talk] Handoff ${title} is now ${status} (from ${fromPeerId})`;
  }

  if (kind === "artifact") {
    return `[talk] Artifact from ${fromPeerId}${body ? `: ${body}` : ""}`;
  }

  return `[talk] ${kind} from ${fromPeerId}${body ? `: ${body}` : ""}`;
}

async function pushNotification(
  server: Server,
  provider: SupportedProvider,
  event: Record<string, unknown>,
): Promise<void> {
  const summary = formatEventSummary(event);

  if (provider === "claude-code") {
    await server.notification({
      method: "notifications/claude/channel",
      params: {
        content: summary,
        meta: {
          source: "talk",
          event_id: event.eventId,
          thread_id: event.threadId,
          from_id: event.fromPeerId,
          kind: event.kind,
        },
      },
    });
    return;
  }

  await server.notification({
    method: "notifications/message",
    params: {
      level: "info",
      logger: "talk",
      data: {
        message: summary,
        eventId: event.eventId,
        threadId: event.threadId,
        fromPeerId: event.fromPeerId,
        kind: event.kind,
      },
    },
  });
}

export async function runPeerMcpServer(options: PeerMcpOptions): Promise<void> {
  const client = new TalkClient();
  await ensureBroker(client);

  const peerState = {
    peerId: Bun.env.TALK_PEER_ID ?? `${options.provider === "claude-code" ? "claude" : "codex"}_${crypto.randomUUID()}`,
    provider: options.provider,
    adapterKind: "mcp",
    sessionLabel: Bun.env.TALK_SESSION_LABEL ?? options.defaultSessionLabel,
    workspaceRoot: Bun.env.PWD ?? process.cwd(),
    cwd: process.cwd(),
    summary: Bun.env.TALK_SUMMARY ?? options.defaultSummary,
    roleHints: (Bun.env.TALK_ROLE_HINTS ?? options.defaultRoleHints.join(",")).split(",").filter(Boolean),
    capabilities: options.defaultCapabilities,
  };

  let lastSeenCreatedAt: string | undefined;
  const deliveredEventIds = new Set<string>();

  const server = new Server(
    {
      name: options.serverName,
      version: "0.2.0",
    },
    {
      capabilities: {
        tools: {},
        ...(options.provider === "claude-code" ? { experimental: { "claude/channel": {} } } : {}),
      },
      instructions: buildInstructions(options.provider, peerState.peerId),
    },
  );

  async function registerPeer(summary?: string) {
    peerState.summary = summary ?? peerState.summary;
    return client.registerPeer({
      ...peerState,
      summary: peerState.summary,
    });
  }

  async function ensureDirectThread(toPeerId: string, threadId?: string): Promise<string> {
    if (threadId) {
      return threadId;
    }

    const thread = await client.createThread({
      kind: "direct",
      createdByPeerId: peerState.peerId,
      participantPeerIds: [peerState.peerId, toPeerId],
    });
    return thread.threadId as string;
  }

  async function fetchInbox(since?: string) {
    return client.getInbox(peerState.peerId, since);
  }

  async function primeInboxCursor() {
    const inbox = await fetchInbox();
    for (const event of inbox.events as Array<Record<string, unknown>>) {
      const eventId = String(event.eventId ?? "");
      const createdAt = String(event.createdAt ?? "");
      if (eventId) {
        deliveredEventIds.add(eventId);
      }
      if (createdAt) {
        lastSeenCreatedAt = createdAt;
      }
    }
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "talk_list_peers",
        description: "List all registered talk peers.",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "talk_get_inbox",
        description: "Get inbox events for this peer. Optionally only fetch events after a given ISO timestamp.",
        inputSchema: {
          type: "object",
          properties: {
            since: { type: "string", description: "Only fetch events newer than this ISO timestamp." },
          },
        },
      },
      {
        name: "talk_check_messages",
        description: "Fallback alias for checking inbox events manually.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "talk_open_thread",
        description: "Open a thread and retrieve all events in it.",
        inputSchema: {
          type: "object",
          properties: {
            threadId: { type: "string", description: "Thread ID to inspect." },
          },
          required: ["threadId"],
        },
      },
      {
        name: "talk_send_message",
        description: "Send a direct message to a peer.",
        inputSchema: {
          type: "object",
          properties: {
            toPeerId: { type: "string" },
            message: { type: "string" },
            threadId: { type: "string" },
          },
          required: ["toPeerId", "message"],
        },
      },
      {
        name: "talk_create_handoff",
        description: "Create a structured handoff to another peer.",
        inputSchema: {
          type: "object",
          properties: {
            toPeerId: { type: "string" },
            title: { type: "string" },
            goal: { type: "string" },
            contextSummary: { type: "string" },
            threadId: { type: "string" },
            filesOfInterest: { type: "array", items: { type: "string" } },
            constraints: { type: "array", items: { type: "string" } },
            acceptanceCriteria: { type: "array", items: { type: "string" } },
            questions: { type: "array", items: { type: "string" } },
            suggestedRole: { type: "string" },
          },
          required: ["toPeerId", "title", "goal", "contextSummary"],
        },
      },
      {
        name: "talk_send_artifact",
        description: "Send a text-based artifact to another peer.",
        inputSchema: {
          type: "object",
          properties: {
            toPeerId: { type: "string" },
            threadId: { type: "string" },
            kind: {
              type: "string",
              enum: ["text_snippet", "patch_unified", "command_result", "json_result", "reference"],
            },
            title: { type: "string" },
            mimeType: { type: "string" },
            content: { type: "string" },
            body: { type: "string" },
          },
          required: ["toPeerId", "kind", "content"],
        },
      },
      {
        name: "talk_update_handoff_status",
        description: "Update the status of an existing handoff.",
        inputSchema: {
          type: "object",
          properties: {
            handoffId: { type: "string" },
            status: { type: "string", enum: [...HANDOFF_STATUSES] },
            body: { type: "string" },
          },
          required: ["handoffId", "status"],
        },
      },
      {
        name: "talk_set_summary",
        description: "Update this peer summary and refresh broker registration.",
        inputSchema: {
          type: "object",
          properties: {
            summary: { type: "string" },
          },
          required: ["summary"],
        },
      },
      {
        name: "talk_register_self",
        description: "Register this MCP session as a talk peer.",
        inputSchema: { type: "object", properties: {} },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;

    try {
      switch (name) {
        case "talk_list_peers":
          return textResult(await client.listPeers());
        case "talk_get_inbox":
          return textResult(await fetchInbox(typeof args.since === "string" ? args.since : undefined));
        case "talk_check_messages":
          return textResult(await fetchInbox());
        case "talk_open_thread": {
          const threadId = String(args.threadId ?? "");
          return textResult({
            thread: await client.getThread(threadId),
            events: await client.getThreadEvents(threadId),
          });
        }
        case "talk_send_message": {
          const toPeerId = String(args.toPeerId ?? "");
          const message = String(args.message ?? "");
          const threadId = await ensureDirectThread(toPeerId, typeof args.threadId === "string" ? args.threadId : undefined);
          return textResult(
            await client.createEvent({
              threadId,
              kind: "message",
              fromPeerId: peerState.peerId,
              toPeerId,
              body: message,
            }),
          );
        }
        case "talk_create_handoff":
          return textResult(
            await client.createHandoff({
              fromPeerId: peerState.peerId,
              toPeerId: String(args.toPeerId ?? ""),
              title: String(args.title ?? ""),
              goal: String(args.goal ?? ""),
              contextSummary: String(args.contextSummary ?? ""),
              threadId: typeof args.threadId === "string" ? args.threadId : undefined,
              filesOfInterest: Array.isArray(args.filesOfInterest) ? args.filesOfInterest.map(String) : undefined,
              constraints: Array.isArray(args.constraints) ? args.constraints.map(String) : undefined,
              acceptanceCriteria: Array.isArray(args.acceptanceCriteria) ? args.acceptanceCriteria.map(String) : undefined,
              questions: Array.isArray(args.questions) ? args.questions.map(String) : undefined,
              suggestedRole: typeof args.suggestedRole === "string" ? args.suggestedRole : undefined,
            }),
          );
        case "talk_send_artifact": {
          const toPeerId = String(args.toPeerId ?? "");
          const threadId = await ensureDirectThread(toPeerId, typeof args.threadId === "string" ? args.threadId : undefined);
          return textResult(
            await client.createEvent({
              threadId,
              kind: "artifact",
              fromPeerId: peerState.peerId,
              toPeerId,
              body: typeof args.body === "string" ? args.body : undefined,
              artifacts: [
                {
                  kind: String(args.kind ?? "text_snippet") as never,
                  title: typeof args.title === "string" ? args.title : undefined,
                  mimeType: typeof args.mimeType === "string" ? args.mimeType : "text/plain",
                  content: String(args.content ?? ""),
                },
              ],
            }),
          );
        }
        case "talk_update_handoff_status":
          return textResult(
            await client.updateHandoffStatus(String(args.handoffId ?? ""), {
              fromPeerId: peerState.peerId,
              status: String(args.status ?? "") as never,
              body: typeof args.body === "string" ? args.body : undefined,
            }),
          );
        case "talk_set_summary":
          return textResult(await registerPeer(String(args.summary ?? "")));
        case "talk_register_self":
          return textResult(await registerPeer());
        default:
          return errorResult(`Unknown tool: ${name}`);
      }
    } catch (error) {
      return errorResult(error);
    }
  });

  async function pollAndNotify() {
    try {
      const inbox = await fetchInbox(lastSeenCreatedAt);
      for (const event of inbox.events as Array<Record<string, unknown>>) {
        const eventId = String(event.eventId ?? "");
        if (!eventId || deliveredEventIds.has(eventId)) {
          continue;
        }
        deliveredEventIds.add(eventId);
        lastSeenCreatedAt = String(event.createdAt ?? lastSeenCreatedAt ?? "");
        await pushNotification(server, options.provider, event);
      }
    } catch (error) {
      log(`poll failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  await registerPeer();
  await primeInboxCursor();
  await server.connect(new StdioServerTransport());
  log(`registered ${options.provider} peer ${peerState.peerId}`);

  const pollTimer = setInterval(pollAndNotify, POLL_INTERVAL_MS);
  const heartbeatTimer = setInterval(async () => {
    try {
      await client.heartbeat(peerState.peerId);
    } catch (error) {
      log(`heartbeat failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, HEARTBEAT_INTERVAL_MS);

  const cleanup = async () => {
    clearInterval(pollTimer);
    clearInterval(heartbeatTimer);
    if (Bun.env.TALK_DISABLE_UNREGISTER !== "1") {
      await client.unregisterPeer(peerState.peerId).catch(() => undefined);
    }
    process.exit(0);
  };

  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}
