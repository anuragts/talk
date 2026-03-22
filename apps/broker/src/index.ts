import { TalkStorage } from "@talk/storage/src/index.ts";
import {
  CreateEventInput,
  CreateHandoffInput,
  PeerRegistration,
  CreateThreadInput,
  TALK_HOST,
  TALK_PORT,
  toJsonResponse,
} from "@talk/protocol/src/index.ts";

const storage = new TalkStorage({
  dbPath: Bun.env.TALK_DB,
});

let server: ReturnType<typeof Bun.serve> | undefined;

function parseJson<T>(request: Request): Promise<T> {
  return request.json() as Promise<T>;
}

function withError(error: unknown, status = 400): Response {
  const message = error instanceof Error ? error.message : String(error);
  return toJsonResponse({ error: message }, { status });
}

function pathParts(pathname: string): string[] {
  return pathname.split("/").filter(Boolean);
}

async function handleRequest(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parts = pathParts(url.pathname);

    if (request.method === "GET" && url.pathname === "/health") {
      return toJsonResponse({ ok: true });
    }

    if (request.method === "GET" && url.pathname === "/v1/status") {
      const expiredPeers = storage.expirePeers();
      return toJsonResponse({
        ok: true,
        host: TALK_HOST,
        port: TALK_PORT,
        expiredPeers,
        ...storage.brokerStatus(),
      });
    }

    if (request.method === "POST" && url.pathname === "/v1/peers/register") {
      const peer = await parseJson<PeerRegistration>(request);
      return toJsonResponse(storage.registerPeer(peer));
    }

    if (request.method === "POST" && url.pathname === "/v1/peers/heartbeat") {
      const body = (await parseJson<{ peerId: string }>(request)) ?? { peerId: "" };
      const peer = storage.heartbeat(body.peerId);
      if (!peer) {
        return withError(`Unknown peer: ${body.peerId}`, 404);
      }
      return toJsonResponse(peer);
    }

    if (request.method === "POST" && url.pathname === "/v1/peers/unregister") {
      const body = (await parseJson<{ peerId: string }>(request)) ?? { peerId: "" };
      return toJsonResponse({ ok: storage.unregisterPeer(body.peerId) });
    }

    if (request.method === "GET" && url.pathname === "/v1/peers") {
      return toJsonResponse(storage.listPeers());
    }

    if (request.method === "GET" && url.pathname === "/v1/threads") {
      return toJsonResponse(storage.listThreads());
    }

    if (request.method === "POST" && url.pathname === "/v1/threads") {
      const body = await parseJson<CreateThreadInput>(request);
      return toJsonResponse(storage.createThread(body));
    }

    if (request.method === "GET" && parts[0] === "v1" && parts[1] === "threads" && parts[2] && parts.length === 3) {
      const thread = storage.getThread(parts[2]);
      if (!thread) {
        return withError(`Unknown thread: ${parts[2]}`, 404);
      }
      return toJsonResponse(thread);
    }

    if (
      request.method === "GET" &&
      parts[0] === "v1" &&
      parts[1] === "threads" &&
      parts[2] &&
      parts[3] === "events"
    ) {
      return toJsonResponse(storage.listThreadEvents(parts[2]));
    }

    if (request.method === "POST" && url.pathname === "/v1/events") {
      const body = await parseJson<CreateEventInput>(request);
      return toJsonResponse(storage.createEvent(body));
    }

    if (request.method === "POST" && url.pathname === "/v1/handoffs") {
      const body = await parseJson<CreateHandoffInput>(request);
      return toJsonResponse(storage.createHandoff(body));
    }

    if (
      request.method === "POST" &&
      parts[0] === "v1" &&
      parts[1] === "handoffs" &&
      parts[2] &&
      parts[3] === "status"
    ) {
      const body = await parseJson<{ fromPeerId: string; status: string; body?: string; metadata?: Record<string, string> }>(request);
      return toJsonResponse(
        storage.updateHandoffStatus({
          handoffId: parts[2],
          fromPeerId: body.fromPeerId,
          status: body.status as never,
          body: body.body,
          metadata: body.metadata,
        }),
      );
    }

    if (request.method === "GET" && parts[0] === "v1" && parts[1] === "inbox" && parts[2]) {
      const since = url.searchParams.get("since") ?? undefined;
      return toJsonResponse(storage.getInbox(parts[2], since));
    }

    if (request.method === "GET" && parts[0] === "v1" && parts[1] === "stream" && parts[2]) {
      const peerId = parts[2];
      let interval: Timer | undefined;
      const stream = new ReadableStream({
        start(controller) {
          let lastSeen = "";
          const send = () => {
            const inbox = storage.getInbox(peerId, lastSeen || undefined);
            for (const event of inbox.events) {
              lastSeen = event.createdAt;
              controller.enqueue(`data: ${JSON.stringify(event)}\n\n`);
            }
          };

          send();
          interval = setInterval(send, 1000);
          controller.enqueue(`event: ready\ndata: {"peerId":"${peerId}"}\n\n`);
        },
        cancel() {
          if (interval) {
            clearInterval(interval);
          }
        },
      });

      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        },
      });
    }

    if (request.method === "POST" && url.pathname === "/v1/admin/shutdown") {
      setTimeout(() => server?.stop(true), 10);
      return toJsonResponse({ ok: true });
    }

    return withError(`Unknown route: ${request.method} ${url.pathname}`, 404);
  } catch (error) {
    return withError(error, 400);
  }
}

server = Bun.serve({
  hostname: TALK_HOST,
  port: TALK_PORT,
  fetch: handleRequest,
});

console.log(`talk broker listening on http://${server.hostname}:${server.port}`);
