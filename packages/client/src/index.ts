import type {
  CreateEventInput,
  CreateHandoffInput,
  CreateThreadInput,
  HandoffStatus,
  PeerRegistration,
} from "@talk/protocol/src/index.ts";
import { TALK_HOST, TALK_PORT } from "@talk/protocol/src/index.ts";

export type TalkClientOptions = {
  baseUrl?: string;
};

export class TalkClient {
  readonly baseUrl: string;

  constructor(options: TalkClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? `http://${TALK_HOST}:${TALK_PORT}`;
  }

  async status() {
    return this.get("/v1/status");
  }

  async registerPeer(input: PeerRegistration) {
    return this.post("/v1/peers/register", input);
  }

  async heartbeat(peerId: string) {
    return this.post("/v1/peers/heartbeat", { peerId });
  }

  async unregisterPeer(peerId: string) {
    return this.post("/v1/peers/unregister", { peerId });
  }

  async listPeers() {
    return this.get("/v1/peers");
  }

  async listThreads() {
    return this.get("/v1/threads");
  }

  async createThread(input: CreateThreadInput) {
    return this.post("/v1/threads", input);
  }

  async getThread(threadId: string) {
    return this.get(`/v1/threads/${threadId}`);
  }

  async getThreadEvents(threadId: string) {
    return this.get(`/v1/threads/${threadId}/events`);
  }

  async createEvent(input: CreateEventInput) {
    return this.post("/v1/events", input);
  }

  async createHandoff(input: CreateHandoffInput) {
    return this.post("/v1/handoffs", input);
  }

  async updateHandoffStatus(handoffId: string, input: { fromPeerId: string; status: HandoffStatus; body?: string }) {
    return this.post(`/v1/handoffs/${handoffId}/status`, input);
  }

  async getInbox(peerId: string, since?: string) {
    const query = since ? `?since=${encodeURIComponent(since)}` : "";
    return this.get(`/v1/inbox/${peerId}${query}`);
  }

  async killBroker() {
    return this.post("/v1/admin/shutdown", {});
  }

  private async get(path: string) {
    const response = await fetch(`${this.baseUrl}${path}`);
    return this.decode(response);
  }

  private async post(path: string, body: unknown) {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return this.decode(response);
  }

  private async decode(response: Response) {
    if (!response.ok) {
      let message = `${response.status} ${response.statusText}`;
      try {
        const payload = await response.json();
        message = payload.error ?? message;
      } catch {
        // ignore body parse failure
      }
      throw new Error(message);
    }

    return response.json();
  }
}
