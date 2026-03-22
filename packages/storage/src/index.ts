import { Database } from "bun:sqlite";
import { asc, desc, eq, lt, sql } from "drizzle-orm";
import { drizzle, type BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import {
  Artifact,
  ArtifactKind,
  artifactFromInput,
  CreateEventInput,
  CreateHandoffInput,
  CreateThreadInput,
  HandoffPayload,
  InboxResponse,
  makeId,
  nowIso,
  PeerRecord,
  PeerRegistration,
  TalkEvent,
  ThreadRecord,
  UpdateHandoffStatusInput,
  validateHandoffStatus,
  validatePeerRegistration,
} from "@talk/protocol/src/index.ts";
import { artifacts, eventDeliveries, events, handoffs, peerHeartbeats, peers, threadParticipants, threads } from "@talk/storage/src/schema.ts";

type Schema = {
  peers: typeof peers;
  peerHeartbeats: typeof peerHeartbeats;
  threads: typeof threads;
  threadParticipants: typeof threadParticipants;
  handoffs: typeof handoffs;
  events: typeof events;
  artifacts: typeof artifacts;
  eventDeliveries: typeof eventDeliveries;
};

type PeerRow = typeof peers.$inferSelect;
type ThreadRow = typeof threads.$inferSelect;
type HandoffRow = typeof handoffs.$inferSelect;
type EventRow = typeof events.$inferSelect;
type ArtifactRow = typeof artifacts.$inferSelect;

type InboxEventRow = {
  eventId: string;
  threadId: string;
  kind: string;
  fromPeerId: string;
  toPeerId: string | null;
  body: string | null;
  handoffId: string | null;
  metadata: string | null;
  createdAt: string;
};

type CountRow = {
  count: number;
};

type JsonValue = Record<string, unknown> | unknown[] | string | number | boolean | null;

export type TalkStorageOptions = {
  dbPath?: string;
};

export class TalkStorage {
  readonly sqlite: Database;
  readonly db: BunSQLiteDatabase<Schema>;
  readonly dbPath: string;

  constructor(options: TalkStorageOptions = {}) {
    this.dbPath = options.dbPath ?? TalkStorage.defaultDbPath();
    this.sqlite = new Database(this.dbPath, { create: true });
    this.sqlite.exec("PRAGMA journal_mode = WAL;");
    this.sqlite.exec("PRAGMA foreign_keys = ON;");
    this.db = drizzle(this.sqlite, {
      schema: {
        peers,
        peerHeartbeats,
        threads,
        threadParticipants,
        handoffs,
        events,
        artifacts,
        eventDeliveries,
      },
    });
    this.migrate();
  }

  static defaultDbPath(): string {
    const home = Bun.env.HOME ?? process.cwd();
    return Bun.env.TALK_DB ?? Bun.env.DB_PATH ?? `${home}/.talk.db`;
  }

  migrate(): void {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS peers (
        peer_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        adapter_kind TEXT NOT NULL,
        session_label TEXT NOT NULL,
        workspace_root TEXT,
        cwd TEXT,
        summary TEXT,
        role_hints TEXT NOT NULL,
        capabilities TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS peer_heartbeats (
        peer_id TEXT NOT NULL,
        seen_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS peer_heartbeats_peer_seen_idx ON peer_heartbeats (peer_id, seen_at);

      CREATE TABLE IF NOT EXISTS threads (
        thread_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        created_by_peer_id TEXT NOT NULL,
        subject TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS thread_participants (
        thread_id TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        PRIMARY KEY (thread_id, peer_id)
      );
      CREATE INDEX IF NOT EXISTS thread_participants_peer_idx ON thread_participants (peer_id);

      CREATE TABLE IF NOT EXISTS handoffs (
        handoff_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        from_peer_id TEXT NOT NULL,
        to_peer_id TEXT NOT NULL,
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        context_summary TEXT NOT NULL,
        files_of_interest TEXT,
        constraints TEXT,
        acceptance_criteria TEXT,
        questions TEXT,
        suggested_role TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS handoffs_to_peer_idx ON handoffs (to_peer_id);
      CREATE INDEX IF NOT EXISTS handoffs_thread_idx ON handoffs (thread_id);

      CREATE TABLE IF NOT EXISTS events (
        event_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        from_peer_id TEXT NOT NULL,
        to_peer_id TEXT,
        body TEXT,
        handoff_id TEXT,
        metadata TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_thread_created_idx ON events (thread_id, created_at);
      CREATE INDEX IF NOT EXISTS events_to_peer_idx ON events (to_peer_id);
      CREATE INDEX IF NOT EXISTS events_handoff_idx ON events (handoff_id);

      CREATE TABLE IF NOT EXISTS artifacts (
        artifact_id TEXT PRIMARY KEY,
        event_id TEXT,
        handoff_id TEXT,
        kind TEXT NOT NULL,
        title TEXT,
        mime_type TEXT NOT NULL,
        content TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS artifacts_event_idx ON artifacts (event_id);
      CREATE INDEX IF NOT EXISTS artifacts_handoff_idx ON artifacts (handoff_id);

      CREATE TABLE IF NOT EXISTS event_deliveries (
        event_id TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        delivered_at TEXT NOT NULL,
        PRIMARY KEY (event_id, peer_id)
      );
    `);
  }

  registerPeer(input: PeerRegistration): PeerRecord {
    const peer = validatePeerRegistration(input);
    const now = nowIso();

    this.db
      .insert(peers)
      .values({
        peerId: peer.peerId,
        provider: peer.provider,
        adapterKind: peer.adapterKind,
        sessionLabel: peer.sessionLabel,
        workspaceRoot: peer.workspaceRoot ?? null,
        cwd: peer.cwd ?? null,
        summary: peer.summary ?? null,
        roleHints: JSON.stringify(peer.roleHints),
        capabilities: JSON.stringify(peer.capabilities),
        status: peer.status ?? "online",
        createdAt: now,
        updatedAt: now,
        lastSeenAt: now,
      })
      .onConflictDoUpdate({
        target: peers.peerId,
        set: {
          provider: peer.provider,
          adapterKind: peer.adapterKind,
          sessionLabel: peer.sessionLabel,
          workspaceRoot: peer.workspaceRoot ?? null,
          cwd: peer.cwd ?? null,
          summary: peer.summary ?? null,
          roleHints: JSON.stringify(peer.roleHints),
          capabilities: JSON.stringify(peer.capabilities),
          status: peer.status ?? "online",
          updatedAt: now,
          lastSeenAt: now,
        },
      })
      .run();

    this.db.insert(peerHeartbeats).values({ peerId: peer.peerId, seenAt: now }).run();
    return this.getPeer(peer.peerId)!;
  }

  heartbeat(peerId: string): PeerRecord | null {
    const now = nowIso();
    this.db
      .update(peers)
      .set({
        lastSeenAt: now,
        updatedAt: now,
        status: "online",
      })
      .where(eq(peers.peerId, peerId))
      .run();
    this.db.insert(peerHeartbeats).values({ peerId, seenAt: now }).run();
    return this.getPeer(peerId);
  }

  unregisterPeer(peerId: string): boolean {
    const exists = this.getPeer(peerId);
    if (!exists) {
      return false;
    }
    this.db.delete(peers).where(eq(peers.peerId, peerId)).run();
    return true;
  }

  listPeers(): PeerRecord[] {
    return this.db
      .select()
      .from(peers)
      .orderBy(desc(peers.updatedAt))
      .all()
      .map((row) => this.mapPeer(row));
  }

  getPeer(peerId: string): PeerRecord | null {
    const row = this.db.select().from(peers).where(eq(peers.peerId, peerId)).get();
    return row ? this.mapPeer(row) : null;
  }

  expirePeers(maxAgeSeconds = 30): number {
    const cutoff = new Date(Date.now() - maxAgeSeconds * 1000).toISOString();
    const expired = this.db
      .select({ peerId: peers.peerId })
      .from(peers)
      .where(lt(peers.lastSeenAt, cutoff))
      .all();
    if (expired.length === 0) {
      return 0;
    }
    this.db.delete(peers).where(lt(peers.lastSeenAt, cutoff)).run();
    return expired.length;
  }

  createThread(input: CreateThreadInput): ThreadRecord {
    const threadId = makeId("thread");
    const now = nowIso();
    const participantPeerIds = [...new Set(input.participantPeerIds)];

    this.db
      .insert(threads)
      .values({
        threadId,
        kind: input.kind,
        createdByPeerId: input.createdByPeerId,
        subject: input.subject ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    if (participantPeerIds.length > 0) {
      this.db
        .insert(threadParticipants)
        .values(participantPeerIds.map((peerId) => ({ threadId, peerId })))
        .run();
    }

    return this.getThread(threadId)!;
  }

  listThreads(): ThreadRecord[] {
    return this.db
      .select()
      .from(threads)
      .orderBy(desc(threads.updatedAt))
      .all()
      .map((row) => this.mapThread(row));
  }

  getThread(threadId: string): ThreadRecord | null {
    const row = this.db.select().from(threads).where(eq(threads.threadId, threadId)).get();
    return row ? this.mapThread(row) : null;
  }

  createEvent(input: CreateEventInput): TalkEvent {
    const eventId = makeId("event");
    const createdAt = nowIso();
    const normalizedArtifacts = (input.artifacts ?? []).map((artifact) => artifactFromInput(artifact));

    this.db
      .insert(events)
      .values({
        eventId,
        threadId: input.threadId,
        kind: input.kind,
        fromPeerId: input.fromPeerId,
        toPeerId: input.toPeerId ?? null,
        body: input.body ?? null,
        handoffId: null,
        metadata: input.metadata ? JSON.stringify(input.metadata) : null,
        createdAt,
      })
      .run();

    if (normalizedArtifacts.length > 0) {
      this.db
        .insert(artifacts)
        .values(
          normalizedArtifacts.map((artifact) => ({
            artifactId: artifact.artifactId,
            eventId,
            handoffId: null,
            kind: artifact.kind,
            title: artifact.title ?? null,
            mimeType: artifact.mimeType,
            content: artifact.content,
            sha256: artifact.sha256,
            sizeBytes: artifact.sizeBytes,
            createdAt,
          })),
        )
        .run();
    }

    this.touchThread(input.threadId, createdAt);
    return this.getEvent(eventId)!;
  }

  createHandoff(input: CreateHandoffInput): { thread: ThreadRecord; event: TalkEvent } {
    const thread =
      input.threadId && this.getThread(input.threadId)
        ? this.getThread(input.threadId)!
        : this.createThread({
            kind: "handoff",
            createdByPeerId: input.fromPeerId,
            participantPeerIds: [input.fromPeerId, input.toPeerId],
            subject: input.title,
          });

    const handoffId = makeId("handoff");
    const eventId = makeId("event");
    const createdAt = nowIso();
    const normalizedArtifacts = (input.artifacts ?? []).map((artifact) => artifactFromInput(artifact));

    this.db
      .insert(handoffs)
      .values({
        handoffId,
        threadId: thread.threadId,
        fromPeerId: input.fromPeerId,
        toPeerId: input.toPeerId,
        title: input.title,
        goal: input.goal,
        contextSummary: input.contextSummary,
        filesOfInterest: JSON.stringify(input.filesOfInterest ?? []),
        constraints: JSON.stringify(input.constraints ?? []),
        acceptanceCriteria: JSON.stringify(input.acceptanceCriteria ?? []),
        questions: JSON.stringify(input.questions ?? []),
        suggestedRole: input.suggestedRole ?? null,
        status: "proposed",
        createdAt,
        updatedAt: createdAt,
      })
      .run();

    this.db
      .insert(events)
      .values({
        eventId,
        threadId: thread.threadId,
        kind: "handoff",
        fromPeerId: input.fromPeerId,
        toPeerId: input.toPeerId,
        body: input.contextSummary,
        handoffId,
        metadata: input.metadata ? JSON.stringify(input.metadata) : null,
        createdAt,
      })
      .run();

    if (normalizedArtifacts.length > 0) {
      this.db
        .insert(artifacts)
        .values(
          normalizedArtifacts.map((artifact) => ({
            artifactId: artifact.artifactId,
            eventId,
            handoffId,
            kind: artifact.kind,
            title: artifact.title ?? null,
            mimeType: artifact.mimeType,
            content: artifact.content,
            sha256: artifact.sha256,
            sizeBytes: artifact.sizeBytes,
            createdAt,
          })),
        )
        .run();
    }

    this.touchThread(thread.threadId, createdAt);
    return { thread, event: this.getEvent(eventId)! };
  }

  updateHandoffStatus(input: UpdateHandoffStatusInput): TalkEvent {
    validateHandoffStatus(input.status);
    const handoff = this.getHandoff(input.handoffId);
    if (!handoff) {
      throw new Error(`Unknown handoff: ${input.handoffId}`);
    }

    const createdAt = nowIso();
    this.db
      .update(handoffs)
      .set({
        status: input.status,
        updatedAt: createdAt,
      })
      .where(eq(handoffs.handoffId, input.handoffId))
      .run();

    const eventId = makeId("event");
    this.db
      .insert(events)
      .values({
        eventId,
        threadId: handoff.threadId,
        kind: "status_update",
        fromPeerId: input.fromPeerId,
        toPeerId: handoff.toPeerId,
        body: input.body ?? null,
        handoffId: input.handoffId,
        metadata: JSON.stringify({ ...(input.metadata ?? {}), status: input.status }),
        createdAt,
      })
      .run();

    this.touchThread(handoff.threadId, createdAt);
    return this.getEvent(eventId)!;
  }

  listThreadEvents(threadId: string): TalkEvent[] {
    return this.db
      .select()
      .from(events)
      .where(eq(events.threadId, threadId))
      .orderBy(asc(events.createdAt))
      .all()
      .map((row) => this.mapEvent(row));
  }

  getEvent(eventId: string): TalkEvent | null {
    const row = this.db.select().from(events).where(eq(events.eventId, eventId)).get();
    return row ? this.mapEvent(row) : null;
  }

  getInbox(peerId: string, since?: string): InboxResponse {
    const peer = this.getPeer(peerId);
    const sinceClause = since ? sql`AND e.created_at > ${since}` : sql``;
    const rows = this.db.all<InboxEventRow>(sql`
      SELECT DISTINCT
        e.event_id AS eventId,
        e.thread_id AS threadId,
        e.kind AS kind,
        e.from_peer_id AS fromPeerId,
        e.to_peer_id AS toPeerId,
        e.body AS body,
        e.handoff_id AS handoffId,
        e.metadata AS metadata,
        e.created_at AS createdAt
      FROM events e
      LEFT JOIN handoffs h ON h.handoff_id = e.handoff_id
      LEFT JOIN thread_participants tp ON tp.thread_id = e.thread_id AND tp.peer_id = ${peerId}
      WHERE (
        e.to_peer_id = ${peerId}
        OR h.to_peer_id = ${peerId}
        OR (e.kind = 'status_update' AND (h.to_peer_id = ${peerId} OR h.from_peer_id = ${peerId}))
        OR tp.peer_id IS NOT NULL
      )
      AND e.from_peer_id != ${peerId}
      ${sinceClause}
      ORDER BY e.created_at ASC
    `);

    return {
      peer,
      events: rows.map((row) =>
        this.mapEvent({
          eventId: row.eventId,
          threadId: row.threadId,
          kind: row.kind,
          fromPeerId: row.fromPeerId,
          toPeerId: row.toPeerId,
          body: row.body,
          handoffId: row.handoffId,
          metadata: row.metadata,
          createdAt: row.createdAt,
        }),
      ),
    };
  }

  getHandoff(handoffId: string): (HandoffPayload & { threadId: string; fromPeerId: string; toPeerId: string }) | null {
    const row = this.db.select().from(handoffs).where(eq(handoffs.handoffId, handoffId)).get();
    if (!row) {
      return null;
    }

    return {
      handoffId: row.handoffId,
      threadId: row.threadId,
      fromPeerId: row.fromPeerId,
      toPeerId: row.toPeerId,
      title: row.title,
      goal: row.goal,
      contextSummary: row.contextSummary,
      filesOfInterest: this.parseJsonArray(row.filesOfInterest),
      constraints: this.parseJsonArray(row.constraints),
      acceptanceCriteria: this.parseJsonArray(row.acceptanceCriteria),
      questions: this.parseJsonArray(row.questions),
      suggestedRole: row.suggestedRole ?? undefined,
      status: validateHandoffStatus(row.status),
      artifacts: this.listArtifactsForHandoff(row.handoffId),
    };
  }

  brokerStatus() {
    return {
      dbPath: this.dbPath,
      peerCount: this.count(peers),
      threadCount: this.count(threads),
      eventCount: this.count(events),
      handoffCount: this.count(handoffs),
    };
  }

  private touchThread(threadId: string, updatedAt: string): void {
    this.db.update(threads).set({ updatedAt }).where(eq(threads.threadId, threadId)).run();
  }

  private count(table: typeof peers | typeof threads | typeof events | typeof handoffs): number {
    const row = this.db.select({ count: sql<number>`count(*)` }).from(table).get() as CountRow | undefined;
    return row?.count ?? 0;
  }

  private mapPeer(row: PeerRow): PeerRecord {
    return {
      peerId: row.peerId,
      provider: row.provider,
      adapterKind: row.adapterKind,
      sessionLabel: row.sessionLabel,
      workspaceRoot: row.workspaceRoot ?? undefined,
      cwd: row.cwd ?? undefined,
      summary: row.summary ?? undefined,
      roleHints: this.parseJsonArray(row.roleHints),
      capabilities: this.parseJsonArray(row.capabilities),
      status: row.status,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastSeenAt: row.lastSeenAt,
    };
  }

  private mapThread(row: ThreadRow): ThreadRecord {
    const participants = this.db
      .select({ peerId: threadParticipants.peerId })
      .from(threadParticipants)
      .where(eq(threadParticipants.threadId, row.threadId))
      .all()
      .map((participant) => participant.peerId);

    return {
      threadId: row.threadId,
      kind: row.kind as ThreadRecord["kind"],
      createdByPeerId: row.createdByPeerId,
      participantPeerIds: participants,
      subject: row.subject ?? undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapEvent(row: EventRow): TalkEvent {
    return {
      eventId: row.eventId,
      threadId: row.threadId,
      kind: row.kind as TalkEvent["kind"],
      fromPeerId: row.fromPeerId,
      toPeerId: row.toPeerId ?? undefined,
      createdAt: row.createdAt,
      body: row.body ?? undefined,
      handoff: row.handoffId ? this.getHandoff(row.handoffId) ?? undefined : undefined,
      artifacts: this.listArtifactsForEvent(row.eventId),
      metadata: row.metadata ? (JSON.parse(row.metadata) as Record<string, string | number | boolean | null>) : undefined,
    };
  }

  private listArtifactsForEvent(eventId: string): Artifact[] {
    return this.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.eventId, eventId))
      .orderBy(asc(artifacts.createdAt))
      .all()
      .map((row) => this.mapArtifact(row));
  }

  private listArtifactsForHandoff(handoffId: string): Artifact[] {
    return this.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.handoffId, handoffId))
      .orderBy(asc(artifacts.createdAt))
      .all()
      .map((row) => this.mapArtifact(row));
  }

  private mapArtifact(row: ArtifactRow): Artifact {
    return {
      artifactId: row.artifactId,
      kind: row.kind as ArtifactKind,
      title: row.title ?? undefined,
      mimeType: row.mimeType,
      content: row.content,
      sha256: row.sha256,
      sizeBytes: row.sizeBytes,
    };
  }

  private parseJsonArray(input: string | null): string[] {
    if (!input) {
      return [];
    }

    const parsed = JSON.parse(input) as JsonValue;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  }
}
