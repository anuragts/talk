import { TalkClient } from "@talk/client/src/index.ts";
import { HANDOFF_STATUSES } from "@talk/protocol/src/index.ts";

const client = new TalkClient();
const args = process.argv.slice(2);

const peerState = {
  peerId: Bun.env.TALK_PEER_ID ?? `codex_${crypto.randomUUID()}`,
  provider: "codex",
  adapterKind: "native-local",
  sessionLabel: Bun.env.TALK_SESSION_LABEL ?? "Codex",
  workspaceRoot: Bun.env.PWD ?? process.cwd(),
  cwd: process.cwd(),
  summary: Bun.env.TALK_SUMMARY ?? "Codex peer optimized for logic and system implementation",
  roleHints: (Bun.env.TALK_ROLE_HINTS ?? "logic,refactor").split(",").filter(Boolean),
  capabilities: [
    "can_message",
    "can_send_artifact.text_snippet",
    "can_send_artifact.patch_unified",
    "can_send_artifact.command_result",
    "can_update_status",
    "can_join_thread",
  ],
};

function parseFlags(rest: string[]) {
  const flags = new Map<string, string[]>();
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (!token.startsWith("--")) {
      continue;
    }
    const key = token.slice(2);
    const value = rest[index + 1] && !rest[index + 1].startsWith("--") ? rest[++index] : "true";
    const current = flags.get(key) ?? [];
    current.push(value);
    flags.set(key, current);
  }
  return {
    get(name: string): string | undefined {
      return flags.get(name)?.[0];
    },
    getAll(name: string): string[] {
      return flags.get(name) ?? [];
    },
  };
}

function must(value: string | undefined, name: string): string {
  if (!value) {
    throw new Error(`Missing --${name}`);
  }
  return value;
}

async function register(summary?: string) {
  return client.registerPeer({
    ...peerState,
    summary: summary ?? peerState.summary,
  });
}

async function ensureThread(threadId: string | undefined, toPeerId: string) {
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

async function main() {
  const [command, ...rest] = args;
  const flags = parseFlags(rest);

  switch (command) {
    case "register":
      console.log(JSON.stringify(await register(flags.get("summary")), null, 2));
      break;
    case "heartbeat":
      console.log(JSON.stringify(await client.heartbeat(peerState.peerId), null, 2));
      break;
    case "inbox":
      console.log(JSON.stringify(await client.getInbox(flags.get("peer") ?? peerState.peerId, flags.get("since")), null, 2));
      break;
    case "send": {
      const toPeerId = must(flags.get("to"), "to");
      const threadId = await ensureThread(flags.get("thread"), toPeerId);
      console.log(
        JSON.stringify(
          await client.createEvent({
            threadId,
            kind: "message",
            fromPeerId: peerState.peerId,
            toPeerId,
            body: must(flags.get("message"), "message"),
          }),
          null,
          2,
        ),
      );
      break;
    }
    case "handoff": {
      console.log(
        JSON.stringify(
          await client.createHandoff({
            threadId: flags.get("thread"),
            fromPeerId: peerState.peerId,
            toPeerId: must(flags.get("to"), "to"),
            title: must(flags.get("title"), "title"),
            goal: must(flags.get("goal"), "goal"),
            contextSummary: must(flags.get("context"), "context"),
            filesOfInterest: flags.getAll("file"),
            constraints: flags.getAll("constraint"),
            acceptanceCriteria: flags.getAll("acceptance"),
            questions: flags.getAll("question"),
            suggestedRole: flags.get("role"),
            artifacts: flags.getAll("file").map((file) => ({
              kind: "reference" as const,
              title: file.split("/").at(-1),
              mimeType: "text/plain",
              content: file,
            })),
          }),
          null,
          2,
        ),
      );
      break;
    }
    case "artifact": {
      const toPeerId = must(flags.get("to"), "to");
      const threadId = await ensureThread(flags.get("thread"), toPeerId);
      const file = flags.get("file");
      const text = flags.get("text");
      const content = file ? await Bun.file(file).text() : must(text, "text");
      console.log(
        JSON.stringify(
          await client.createEvent({
            threadId,
            kind: "artifact",
            fromPeerId: peerState.peerId,
            toPeerId,
            body: flags.get("body"),
            artifacts: [
              {
                kind: must(flags.get("kind"), "kind") as never,
                title: flags.get("title") ?? file?.split("/").at(-1),
                mimeType: flags.get("mime") ?? "text/plain",
                content,
              },
            ],
          }),
          null,
          2,
        ),
      );
      break;
    }
    case "handoff-status": {
      const state = must(flags.get("state"), "state");
      if (!HANDOFF_STATUSES.includes(state as never)) {
        throw new Error(`Invalid state ${state}`);
      }
      console.log(
        JSON.stringify(
          await client.updateHandoffStatus(must(flags.get("id"), "id"), {
            fromPeerId: peerState.peerId,
            status: state as never,
            body: flags.get("body"),
          }),
          null,
          2,
        ),
      );
      break;
    }
    case "set-summary":
      console.log(JSON.stringify(await register(must(flags.get("summary"), "summary")), null, 2));
      break;
    case "session": {
      console.log(JSON.stringify(await register(flags.get("summary")), null, 2));
      const interval = setInterval(async () => {
        try {
          await client.heartbeat(peerState.peerId);
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
        }
      }, 10_000);

      process.on("SIGINT", async () => {
        clearInterval(interval);
        await client.unregisterPeer(peerState.peerId).catch(() => undefined);
        process.exit(0);
      });

      while (true) {
        const inbox = await client.getInbox(peerState.peerId);
        console.log(JSON.stringify(inbox, null, 2));
        await Bun.sleep(10_000);
      }
    }
    default:
      console.log(
        [
          "codex-local adapter",
          "",
          "Commands:",
          "  register [--summary <text>]",
          "  heartbeat",
          "  inbox [--peer <peer-id>] [--since <iso>]",
          "  send --to <peer-id> --message <text> [--thread <thread-id>]",
          "  handoff --to <peer-id> --title <title> --goal <text> --context <text> [--file <path>]... [--constraint <text>]... [--acceptance <text>]... [--question <text>]... [--role <role>]",
          "  artifact --to <peer-id> --kind <kind> (--file <path> | --text <text>) [--thread <thread-id>]",
          "  handoff-status --id <handoff-id> --state <state> [--body <text>]",
          "  set-summary --summary <text>",
          "  session [--summary <text>]",
        ].join("\n"),
      );
      if (command) {
        process.exitCode = 1;
      }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
