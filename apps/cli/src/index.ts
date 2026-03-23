import { TalkClient } from "@talk/client/src/index.ts";
import { artifactFromInput, HANDOFF_STATUSES, TALK_HOST, TALK_PORT } from "@talk/protocol/src/index.ts";

const client = new TalkClient();
const args = process.argv.slice(2);

function usage(): string {
  return [
    "talk CLI",
    "",
    "Commands:",
    "  status",
    "  peers",
    "  threads",
    "  thread <thread-id>",
    "  inbox <peer-id>",
    "  send --from <peer-id> --to <peer-id> --message <text> [--thread <thread-id>]",
    "  handoff --from <peer-id> --to <peer-id> --title <title> --goal <text> --context <text> [--thread <thread-id>] [--file <path>]... [--constraint <text>]... [--acceptance <text>]... [--question <text>]... [--role <role>]",
    "  send-artifact --from <peer-id> --to <peer-id> --kind <kind> (--file <path> | --text <text>) [--title <title>] [--mime <mime>] [--thread <thread-id>]",
    "  handoff-status --id <handoff-id> --from <peer-id> --state <state> [--body <text>]",
    "  tail --peer <peer-id>",
    "  team [init|validate-config|doctor]",
    "  doctor",
    "  kill-broker",
  ].join("\n");
}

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

async function readArtifactContent(flags: ReturnType<typeof parseFlags>) {
  const file = flags.get("file");
  const text = flags.get("text");
  if (file) {
    return {
      content: await Bun.file(file).text(),
      title: flags.get("title") ?? file.split("/").at(-1),
    };
  }
  if (text) {
    return {
      content: text,
      title: flags.get("title"),
    };
  }
  throw new Error("Provide --file or --text");
}

async function ensureThread(flags: ReturnType<typeof parseFlags>, fromPeerId: string, toPeerId: string) {
  const existing = flags.get("thread");
  if (existing) {
    return existing;
  }
  const thread = await client.createThread({
    kind: "direct",
    createdByPeerId: fromPeerId,
    participantPeerIds: [fromPeerId, toPeerId],
  });
  return thread.threadId as string;
}

async function main() {
  const [command, ...rest] = args;
  const flags = parseFlags(rest);

  switch (command) {
    case "status": {
      console.log(JSON.stringify(await client.status(), null, 2));
      break;
    }
    case "peers": {
      console.log(JSON.stringify(await client.listPeers(), null, 2));
      break;
    }
    case "threads": {
      console.log(JSON.stringify(await client.listThreads(), null, 2));
      break;
    }
    case "thread": {
      const threadId = rest[0];
      if (!threadId) {
        throw new Error("Missing thread-id");
      }
      const thread = await client.getThread(threadId);
      const events = await client.getThreadEvents(threadId);
      console.log(JSON.stringify({ thread, events }, null, 2));
      break;
    }
    case "inbox": {
      const peerId = rest[0];
      if (!peerId) {
        throw new Error("Missing peer-id");
      }
      console.log(JSON.stringify(await client.getInbox(peerId), null, 2));
      break;
    }
    case "send": {
      const fromPeerId = must(flags.get("from"), "from");
      const toPeerId = must(flags.get("to"), "to");
      const body = must(flags.get("message"), "message");
      const threadId = await ensureThread(flags, fromPeerId, toPeerId);
      console.log(
        JSON.stringify(
          await client.createEvent({
            threadId,
            kind: "message",
            fromPeerId,
            toPeerId,
            body,
          }),
          null,
          2,
        ),
      );
      break;
    }
    case "handoff": {
      const fromPeerId = must(flags.get("from"), "from");
      const toPeerId = must(flags.get("to"), "to");
      const artifactFiles = await Promise.all(
        flags.getAll("file").map(async (path) => ({
          kind: "reference" as const,
          title: path.split("/").at(-1),
          mimeType: "text/plain",
          content: path,
        })),
      );
      console.log(
        JSON.stringify(
          await client.createHandoff({
            threadId: flags.get("thread"),
            fromPeerId,
            toPeerId,
            title: must(flags.get("title"), "title"),
            goal: must(flags.get("goal"), "goal"),
            contextSummary: must(flags.get("context"), "context"),
            filesOfInterest: flags.getAll("file"),
            constraints: flags.getAll("constraint"),
            acceptanceCriteria: flags.getAll("acceptance"),
            questions: flags.getAll("question"),
            suggestedRole: flags.get("role"),
            artifacts: artifactFiles,
          }),
          null,
          2,
        ),
      );
      break;
    }
    case "send-artifact": {
      const fromPeerId = must(flags.get("from"), "from");
      const toPeerId = must(flags.get("to"), "to");
      const kind = must(flags.get("kind"), "kind") as Parameters<typeof artifactFromInput>[0]["kind"];
      const threadId = await ensureThread(flags, fromPeerId, toPeerId);
      const artifactPayload = await readArtifactContent(flags);
      console.log(
        JSON.stringify(
          await client.createEvent({
            threadId,
            kind: "artifact",
            fromPeerId,
            toPeerId,
            body: flags.get("body"),
            artifacts: [
              {
                kind,
                title: artifactPayload.title,
                mimeType: flags.get("mime") ?? "text/plain",
                content: artifactPayload.content,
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
            fromPeerId: must(flags.get("from"), "from"),
            status: state as never,
            body: flags.get("body"),
          }),
          null,
          2,
        ),
      );
      break;
    }
    case "tail": {
      const peerId = must(flags.get("peer"), "peer");
      let since: string | undefined;
      while (true) {
        const inbox = await client.getInbox(peerId, since);
        for (const event of inbox.events as Array<{ createdAt: string }>) {
          since = event.createdAt;
          console.log(JSON.stringify(event));
        }
        await Bun.sleep(1000);
      }
    }
    case "doctor": {
      try {
        const status = await client.status();
        console.log(
          JSON.stringify(
            {
              ok: true,
              broker: status,
              target: `http://${TALK_HOST}:${TALK_PORT}`,
            },
            null,
            2,
          ),
        );
      } catch (error) {
        console.log(
          JSON.stringify(
            {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
              target: `http://${TALK_HOST}:${TALK_PORT}`,
            },
            null,
            2,
          ),
        );
        process.exitCode = 1;
      }
      break;
    }
    case "team": {
      const subprocess = Bun.spawn(["bun", "run", "apps/team-ui/src/index.ts", ...rest], {
        cwd: process.cwd(),
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      });
      const code = await subprocess.exited;
      process.exit(code);
    }
    case "kill-broker": {
      console.log(JSON.stringify(await client.killBroker(), null, 2));
      break;
    }
    default: {
      console.log(usage());
      if (command) {
        process.exitCode = 1;
      }
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  console.error("");
  console.error(usage());
  process.exit(1);
});
