import { createHmac, randomUUID } from "node:crypto";

/**
 * Video provider port. The application owns WHO may join and WHEN; the provider only hosts the call.
 * A room is private (no one can enter without a token), is created per appointment, and every token is
 * personal and expires when the visit window closes.
 */
export class VideoError extends Error {
  constructor(message: string, public readonly retryable: boolean) {
    super(message);
    this.name = "VideoError";
  }
}

export type VideoRole = "DOCTOR" | "PATIENT";
export interface VideoProvider {
  readonly name: "DAILY" | "MOCK";
  /** Creates a private room that the provider itself closes at `expiresAt`. */
  createRoom(o: { appointmentId: string; expiresAt: Date }): Promise<{ roomId: string; url: string }>;
  /** A personal, short-lived token. The doctor is the room owner; the patient is a plain participant. */
  issueToken(o: { roomId: string; userId: string; displayName: string; role: VideoRole; expiresAt: Date }): Promise<{ token: string }>;
  /** Where the room lives. The URL alone grants nothing: entry needs a personal token. */
  roomUrl(roomId: string): string;
  /** Best effort: ends the room for everyone. Safe to call twice. */
  closeRoom(roomId: string): Promise<void>;
}

// ───────────── Daily (REST) ─────────────
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/**
 * Daily REST adapter (rooms and meeting tokens).
 * UNVERIFIED against a live Daily account: shapes follow Daily's public REST documentation and are exercised only
 * against a fake HTTP layer. Run a real two-device test call in the provider's sandbox before launch.
 */
export class DailyVideo implements VideoProvider {
  readonly name = "DAILY" as const;
  constructor(private o: { apiKey: string; domain: string; baseUrl?: string; timeoutMs?: number; fetch?: FetchLike }) {}

  private async call<T>(method: "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
    const doFetch: FetchLike = this.o.fetch ?? ((u, i) => fetch(u, i));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 10_000);
    let res;
    try {
      res = await doFetch(`${this.o.baseUrl ?? "https://api.daily.co"}${path}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.o.apiKey}` },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: ctl.signal,
      });
    } catch {
      throw new VideoError("Video service unreachable or timed out", true);
    } finally { clearTimeout(timer); }
    const text = await res.text();
    if (!res.ok) throw new VideoError(`Video service rejected the request (HTTP ${res.status})`, res.status === 429 || res.status >= 500);
    try { return (text ? JSON.parse(text) : {}) as T; } catch { throw new VideoError("Video service returned an unreadable response", true); }
  }

  async createRoom(o: { appointmentId: string; expiresAt: Date }) {
    // The name is unguessable; privacy "private" additionally means a token is required to enter.
    const name = `dc-${randomUUID().replace(/-/g, "")}`;
    const r = await this.call<{ name: string; url?: string }>("POST", "/v1/rooms", {
      name, privacy: "private",
      properties: { exp: Math.floor(o.expiresAt.getTime() / 1000), eject_at_room_exp: true, max_participants: 2, enable_chat: true, enable_screenshare: false, start_video_off: false, start_audio_off: false },
    });
    return { roomId: r.name, url: r.url ?? this.roomUrl(r.name) };
  }
  roomUrl(roomId: string) { return `https://${this.o.domain}.daily.co/${roomId}`; }
  async issueToken(o: { roomId: string; userId: string; displayName: string; role: VideoRole; expiresAt: Date }) {
    const r = await this.call<{ token: string }>("POST", "/v1/meeting-tokens", {
      properties: { room_name: o.roomId, user_id: o.userId, user_name: o.displayName, is_owner: o.role === "DOCTOR", exp: Math.floor(o.expiresAt.getTime() / 1000), eject_at_token_exp: true },
    });
    return { token: r.token };
  }
  async closeRoom(roomId: string) {
    try { await this.call("DELETE", `/v1/rooms/${encodeURIComponent(roomId)}`); }
    catch (e) { if (!(e instanceof VideoError && /HTTP 404/.test(e.message))) throw e; } // already gone is fine
  }
}

// ───────────── Mock (development and tests only; refused in production when online consults are on) ─────────────
export class MockVideo implements VideoProvider {
  readonly name = "MOCK" as const;
  readonly secret = "mock-video-secret-for-tests-only-0123456789";
  readonly rooms = new Map<string, { appointmentId: string; expiresAt: Date; closed: boolean }>();
  readonly tokens: { roomId: string; userId: string; role: VideoRole; expiresAt: Date }[] = [];
  readonly calls = { createRoom: 0, issueToken: 0, closeRoom: 0 };
  failNext: { op: "createRoom" | "issueToken" | "closeRoom" }[] = [];

  private maybeFail(op: "createRoom" | "issueToken" | "closeRoom") {
    const i = this.failNext.findIndex((f) => f.op === op);
    if (i >= 0) { this.failNext.splice(i, 1); throw new VideoError("Video service unreachable or timed out", true); }
  }
  async createRoom(o: { appointmentId: string; expiresAt: Date }) {
    this.calls.createRoom++;
    this.maybeFail("createRoom");
    const roomId = `mock-${randomUUID()}`;
    this.rooms.set(roomId, { appointmentId: o.appointmentId, expiresAt: o.expiresAt, closed: false });
    return { roomId, url: this.roomUrl(roomId) };
  }
  roomUrl(roomId: string) { return `https://video.example.test/${roomId}`; }
  async issueToken(o: { roomId: string; userId: string; displayName: string; role: VideoRole; expiresAt: Date }) {
    this.calls.issueToken++;
    this.maybeFail("issueToken");
    const room = this.rooms.get(o.roomId);
    if (!room || room.closed) throw new VideoError("Video service rejected the request (HTTP 404)", false);
    this.tokens.push({ roomId: o.roomId, userId: o.userId, role: o.role, expiresAt: o.expiresAt });
    const body = `${o.roomId}.${o.role}.${Math.floor(o.expiresAt.getTime() / 1000)}`;
    return { token: `${body}.${createHmac("sha256", this.secret).update(body).digest("hex").slice(0, 24)}` };
  }
  async closeRoom(roomId: string) {
    this.calls.closeRoom++;
    this.maybeFail("closeRoom");
    const r = this.rooms.get(roomId);
    if (r) r.closed = true;
  }
}
