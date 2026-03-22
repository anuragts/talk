const encoder = new TextEncoder();

export const TALK_DEFAULT_PORT = 7899;
export const TALK_DEFAULT_HOST = "127.0.0.1";
export const TALK_MAX_ARTIFACT_BYTES = 128 * 1024;

export function resolveTalkPort(): number {
  const raw = Bun.env.TALK_PORT ?? Bun.env.PORT ?? String(TALK_DEFAULT_PORT);
  const port = Number(raw);
  if (!Number.isFinite(port) || port <= 0) {
    return TALK_DEFAULT_PORT;
  }
  return port;
}

export function resolveTalkHost(): string {
  return Bun.env.TALK_HOST ?? Bun.env.HOST ?? TALK_DEFAULT_HOST;
}

export const TALK_PORT = resolveTalkPort();
export const TALK_HOST = resolveTalkHost();

export const EVENT_KINDS = [
  "message",
  "handoff",
  "response",
  "status_update",
  "artifact",
  "presence",
  "system",
] as const;

export const THREAD_KINDS = ["direct", "handoff"] as const;

export const ARTIFACT_KINDS = [
  "text_snippet",
  "patch_unified",
  "command_result",
  "json_result",
  "reference",
] as const;

export const HANDOFF_STATUSES = [
  "proposed",
  "seen",
  "accepted",
  "in_progress",
  "blocked",
  "completed",
  "declined",
  "cancelled",
] as const;

export type ProviderId = "claude-code" | "codex" | string;
export type EventKind = (typeof EVENT_KINDS)[number];
export type ThreadKind = (typeof THREAD_KINDS)[number];
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];
export type HandoffStatus = (typeof HANDOFF_STATUSES)[number];

export type PeerRegistration = {
  peerId: string;
  provider: ProviderId;
  adapterKind: "mcp" | "native-local" | string;
  sessionLabel: string;
  workspaceRoot?: string;
  cwd?: string;
  summary?: string;
  roleHints: string[];
  capabilities: string[];
  status?: string;
};

export type PeerRecord = PeerRegistration & {
  status: string;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
};

export type Artifact = {
  artifactId: string;
  kind: ArtifactKind;
  title?: string;
  mimeType: string;
  content: string;
  sha256: string;
  sizeBytes: number;
};

export type HandoffPayload = {
  handoffId: string;
  title: string;
  goal: string;
  contextSummary: string;
  filesOfInterest?: string[];
  constraints?: string[];
  acceptanceCriteria?: string[];
  questions?: string[];
  suggestedRole?: string;
  status: HandoffStatus;
  artifacts?: Artifact[];
};

export type TalkEvent = {
  eventId: string;
  threadId: string;
  kind: EventKind;
  fromPeerId: string;
  toPeerId?: string;
  createdAt: string;
  body?: string;
  handoff?: HandoffPayload;
  artifacts?: Artifact[];
  metadata?: Record<string, string | number | boolean | null>;
};

export type ThreadRecord = {
  threadId: string;
  kind: ThreadKind;
  createdByPeerId: string;
  participantPeerIds: string[];
  subject?: string;
  createdAt: string;
  updatedAt: string;
};

export type CreateThreadInput = {
  kind: ThreadKind;
  createdByPeerId: string;
  participantPeerIds: string[];
  subject?: string;
};

export type CreateEventInput = {
  threadId: string;
  kind: Extract<EventKind, "message" | "response" | "artifact" | "status_update" | "system">;
  fromPeerId: string;
  toPeerId?: string;
  body?: string;
  artifacts?: ArtifactInput[];
  metadata?: Record<string, string | number | boolean | null>;
};

export type ArtifactInput = {
  kind: ArtifactKind;
  title?: string;
  mimeType: string;
  content: string;
};

export type CreateHandoffInput = {
  threadId?: string;
  fromPeerId: string;
  toPeerId: string;
  title: string;
  goal: string;
  contextSummary: string;
  filesOfInterest?: string[];
  constraints?: string[];
  acceptanceCriteria?: string[];
  questions?: string[];
  suggestedRole?: string;
  artifacts?: ArtifactInput[];
  metadata?: Record<string, string | number | boolean | null>;
};

export type UpdateHandoffStatusInput = {
  handoffId: string;
  fromPeerId: string;
  status: HandoffStatus;
  body?: string;
  metadata?: Record<string, string | number | boolean | null>;
};

export type InboxResponse = {
  peer: PeerRecord | null;
  events: TalkEvent[];
};

export function nowIso(): string {
  return new Date().toISOString();
}

export function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export function ensureEnum<T extends string>(value: string, allowed: readonly T[], field: string): T {
  if ((allowed as readonly string[]).includes(value)) {
    return value as T;
  }

  throw new Error(`Invalid ${field}: ${value}`);
}

export function hashContent(content: string): string {
  const digest = Bun.CryptoHasher.hash("sha256", encoder.encode(content), "hex");
  return digest;
}

export function artifactFromInput(input: ArtifactInput): Artifact {
  const sizeBytes = encoder.encode(input.content).byteLength;
  if (sizeBytes > TALK_MAX_ARTIFACT_BYTES) {
    throw new Error(`Artifact exceeds max size of ${TALK_MAX_ARTIFACT_BYTES} bytes`);
  }

  return {
    artifactId: makeId("artifact"),
    kind: ensureEnum(input.kind, ARTIFACT_KINDS, "artifact kind"),
    title: input.title,
    mimeType: input.mimeType,
    content: input.content,
    sha256: hashContent(input.content),
    sizeBytes,
  };
}

export function validateHandoffStatus(status: string): HandoffStatus {
  return ensureEnum(status, HANDOFF_STATUSES, "handoff status");
}

export function validatePeerRegistration(input: PeerRegistration): PeerRegistration {
  if (!input.peerId || !input.provider || !input.adapterKind || !input.sessionLabel) {
    throw new Error("peerId, provider, adapterKind, and sessionLabel are required");
  }

  return {
    ...input,
    roleHints: input.roleHints ?? [],
    capabilities: input.capabilities ?? [],
    status: input.status ?? "online",
  };
}

export function toJsonResponse(data: unknown, init?: ResponseInit): Response {
  return Response.json(data, init);
}
