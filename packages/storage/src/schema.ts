import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const peers = sqliteTable("peers", {
  peerId: text("peer_id").primaryKey(),
  provider: text("provider").notNull(),
  adapterKind: text("adapter_kind").notNull(),
  sessionLabel: text("session_label").notNull(),
  workspaceRoot: text("workspace_root"),
  cwd: text("cwd"),
  summary: text("summary"),
  roleHints: text("role_hints").notNull(),
  capabilities: text("capabilities").notNull(),
  status: text("status").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  lastSeenAt: text("last_seen_at").notNull(),
});

export const peerHeartbeats = sqliteTable(
  "peer_heartbeats",
  {
    peerId: text("peer_id").notNull(),
    seenAt: text("seen_at").notNull(),
  },
  (table) => ({
    peerSeenIdx: index("peer_heartbeats_peer_seen_idx").on(table.peerId, table.seenAt),
  }),
);

export const threads = sqliteTable("threads", {
  threadId: text("thread_id").primaryKey(),
  kind: text("kind").notNull(),
  createdByPeerId: text("created_by_peer_id").notNull(),
  subject: text("subject"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const threadParticipants = sqliteTable(
  "thread_participants",
  {
    threadId: text("thread_id").notNull(),
    peerId: text("peer_id").notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.threadId, table.peerId] }),
    peerIdx: index("thread_participants_peer_idx").on(table.peerId),
  }),
);

export const handoffs = sqliteTable(
  "handoffs",
  {
    handoffId: text("handoff_id").primaryKey(),
    threadId: text("thread_id").notNull(),
    fromPeerId: text("from_peer_id").notNull(),
    toPeerId: text("to_peer_id").notNull(),
    title: text("title").notNull(),
    goal: text("goal").notNull(),
    contextSummary: text("context_summary").notNull(),
    filesOfInterest: text("files_of_interest"),
    constraints: text("constraints"),
    acceptanceCriteria: text("acceptance_criteria"),
    questions: text("questions"),
    suggestedRole: text("suggested_role"),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => ({
    toPeerIdx: index("handoffs_to_peer_idx").on(table.toPeerId),
    threadIdx: index("handoffs_thread_idx").on(table.threadId),
  }),
);

export const events = sqliteTable(
  "events",
  {
    eventId: text("event_id").primaryKey(),
    threadId: text("thread_id").notNull(),
    kind: text("kind").notNull(),
    fromPeerId: text("from_peer_id").notNull(),
    toPeerId: text("to_peer_id"),
    body: text("body"),
    handoffId: text("handoff_id"),
    metadata: text("metadata"),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    threadIdx: index("events_thread_created_idx").on(table.threadId, table.createdAt),
    toPeerIdx: index("events_to_peer_idx").on(table.toPeerId),
    handoffIdx: index("events_handoff_idx").on(table.handoffId),
  }),
);

export const artifacts = sqliteTable(
  "artifacts",
  {
    artifactId: text("artifact_id").primaryKey(),
    eventId: text("event_id"),
    handoffId: text("handoff_id"),
    kind: text("kind").notNull(),
    title: text("title"),
    mimeType: text("mime_type").notNull(),
    content: text("content").notNull(),
    sha256: text("sha256").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    eventIdx: index("artifacts_event_idx").on(table.eventId),
    handoffIdx: index("artifacts_handoff_idx").on(table.handoffId),
  }),
);

export const eventDeliveries = sqliteTable(
  "event_deliveries",
  {
    eventId: text("event_id").notNull(),
    peerId: text("peer_id").notNull(),
    deliveredAt: text("delivered_at").notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.eventId, table.peerId] }),
  }),
);
