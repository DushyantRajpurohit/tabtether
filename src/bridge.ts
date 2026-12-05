import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";

const PROTOCOL_VERSION = 2;
const HELLO_TIMEOUT_MS = 5_000;
const EXTENSION_WAIT_MS = 6_000;

export interface Session {
  id: string;
  client: string;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

type Mode = "hub" | "client";

/**
 * Connects agent sessions to the browser extension.
 *
 * The first tabtether process to start listens on 127.0.0.1:<port> and becomes the hub: the extension
 * connects to it, and so do the tabtether processes of any later agent sessions, which then relay
 * their calls through it. When the hub's agent exits, a remaining session takes the port over and
 * the extension reconnects to it.
 *
 * The extension must come from a chrome-extension:// origin; agent sessions must send no Origin at all,
 * which browsers cannot do. Both must present the pairing token, so a web page cannot drive the browser.
 */
export class Bridge {
  readonly session: Session = { id: randomBytes(4).toString("hex"), client: "agent" };

  private mode: Mode | null = null;
  private establishing: Promise<void> | null = null;
  private lastError: string | null = null;
  private closing = false;

  // Hub state
  private wss: WebSocketServer | null = null;
  private extension: WebSocket | null = null;
  private extensionPending = new Map<number, Pending>();
  private nextExtensionId = 1;
  private extensionWaiters: Array<() => void> = [];
  private agents = new Map<WebSocket, Session>();

  // Client state
  private hub: WebSocket | null = null;
  private hubPending = new Map<number, Pending>();
  private nextHubId = 1;

  constructor(
    private readonly token: string,
    readonly port: number,
  ) {}

  get role(): Mode | null {
    return this.mode;
  }

  /** Call once the agent's name is known (after MCP initialize), so the user can see who acts. */
  setClientName(name: string | undefined): void {
    if (!name) return;
    this.session.client = name;
    if (this.mode === "client") this.hub?.send(JSON.stringify({ type: "session", session: this.session }));
    if (this.mode === "hub") this.announceSessions();
  }

  /** Become the hub or join one. Never throws; failures are reported on the next call. */
  start(): Promise<void> {
    if (this.mode) return Promise.resolve();
    if (!this.establishing) {
      this.establishing = this.establish().finally(() => {
        this.establishing = null;
      });
    }
    return this.establishing;
  }

  private async establish(): Promise<void> {
    if (this.closing) return;
    // Two sessions can race for a free port; whoever loses joins the winner.
    for (let attempt = 0; attempt < 3 && !this.mode; attempt++) {
      if (await this.tryListen()) {
        this.mode = "hub";
        this.lastError = null;
        this.announceSessions();
        return;
      }
      if (this.lastError && !this.lastError.startsWith("busy")) return;
      if (await this.tryJoin()) {
        this.mode = "client";
        this.lastError = null;
        return;
      }
      if (this.lastError?.startsWith("fatal:")) return;
      await new Promise((r) => setTimeout(r, 100 + Math.random() * 300));
    }
  }

  // ---------------- hub ----------------

  private tryListen(): Promise<boolean> {
    return new Promise((resolve) => {
      const wss = new WebSocketServer({
        host: "127.0.0.1",
        port: this.port,
        maxPayload: 64 * 1024 * 1024,
        verifyClient: (info: { origin?: string }) =>
          !info.origin || info.origin.startsWith("chrome-extension://"),
      });
      wss.once("listening", () => {
        this.wss = wss;
        wss.on("connection", (ws, req) => this.onConnection(ws, req));
        resolve(true);
      });
      wss.once("error", (err: NodeJS.ErrnoException) => {
        this.lastError =
          err.code === "EADDRINUSE" ? "busy" : `Could not listen on 127.0.0.1:${this.port}: ${err.message}`;
        wss.close();
        resolve(false);
      });
    });
  }

  private onConnection(ws: WebSocket, req: IncomingMessage): void {
    const origin = req.headers.origin;
    const helloTimer = setTimeout(() => ws.close(4000, "hello timeout"), HELLO_TIMEOUT_MS);
    ws.once("message", (data) => {
      clearTimeout(helloTimer);
      let hello: { type?: string; token?: string; session?: Session };
      try {
        hello = JSON.parse(String(data));
      } catch {
        ws.close(4000, "bad hello");
        return;
      }
      if (!this.tokenMatches(hello.token)) {
        ws.close(4001, "bad token");
        return;
      }
      if (hello.type === "hello" && origin?.startsWith("chrome-extension://")) {
        this.acceptExtension(ws);
      } else if (hello.type === "agent-hello" && !origin && hello.session) {
        this.acceptAgent(ws, hello.session);
      } else {
        ws.close(4000, "unexpected hello");
      }
    });
  }

  private acceptExtension(ws: WebSocket): void {
    if (this.extension && this.extension !== ws) this.extension.close(4002, "replaced by a newer connection");
    this.extension = ws;
    ws.send(JSON.stringify({ type: "welcome", version: PROTOCOL_VERSION }));
    this.announceSessions();
    ws.on("message", (raw) => settle(this.extensionPending, String(raw)));
    ws.on("close", () => {
      if (this.extension !== ws) return;
      this.extension = null;
      rejectAll(this.extensionPending, "The browser extension disconnected.");
    });
    for (const wake of this.extensionWaiters.splice(0)) wake();
  }

  private acceptAgent(ws: WebSocket, session: Session): void {
    this.agents.set(ws, sanitizeSession(session));
    ws.send(JSON.stringify({ type: "welcome", version: PROTOCOL_VERSION }));
    this.announceSessions();
    ws.on("message", (raw) => {
      let msg: { type?: string; id?: number; method?: string; params?: Record<string, unknown>; timeoutMs?: number; session?: Session };
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.type === "session" && msg.session) {
        this.agents.set(ws, sanitizeSession(msg.session));
        this.announceSessions();
        return;
      }
      if (typeof msg.id !== "number" || typeof msg.method !== "string") return;
      const id = msg.id;
      const params = { ...(msg.params ?? {}), session: this.agents.get(ws) };
      this.dispatch(msg.method, params, Math.min(msg.timeoutMs ?? 90_000, 120_000)).then(
        (result) => send(ws, { id, result }),
        (err: Error) => send(ws, { id, error: err.message }),
      );
    });
    ws.on("close", () => {
      this.agents.delete(ws);
      this.announceSessions();
    });
  }

  private announceSessions(): void {
    if (!this.extension || this.extension.readyState !== WebSocket.OPEN) return;
    const sessions = [this.session, ...this.agents.values()];
    this.extension.send(JSON.stringify({ type: "sessions", sessions }));
  }

  private async waitForExtension(ms: number): Promise<void> {
    if (this.extension?.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.extensionWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** Hub only: send a command to the extension. */
  private async dispatch(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    // The extension's service worker reconnects on a timer, so give it a moment.
    await this.waitForExtension(EXTENSION_WAIT_MS);
    const ext = this.extension;
    if (!ext || ext.readyState !== WebSocket.OPEN) {
      throw new Error(
        "The tabtether extension is not connected. Make sure Chrome is open with the extension installed, " +
          "and that the token from `npx tabtether token` is pasted into the extension popup.",
      );
    }
    const id = this.nextExtensionId++;
    return request(this.extensionPending, id, method, timeoutMs, () => ext.send(JSON.stringify({ id, method, params })));
  }

  // ---------------- client ----------------

  private tryJoin(): Promise<boolean> {
    return new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}`, { maxPayload: 64 * 1024 * 1024 });
      let welcomed = false;
      const timer = setTimeout(() => ws.terminate(), HELLO_TIMEOUT_MS);
      ws.once("open", () =>
        ws.send(JSON.stringify({ type: "agent-hello", token: this.token, session: this.session, version: PROTOCOL_VERSION })),
      );
      ws.on("message", (raw) => {
        if (welcomed) {
          settle(this.hubPending, String(raw));
          return;
        }
        let msg: { type?: string };
        try {
          msg = JSON.parse(String(raw));
        } catch {
          msg = {};
        }
        if (msg.type !== "welcome") return;
        welcomed = true;
        clearTimeout(timer);
        this.hub = ws;
        resolve(true);
      });
      ws.on("close", (code) => {
        clearTimeout(timer);
        if (!welcomed) {
          this.lastError =
            code === 4001
              ? "fatal: Another tabtether session is running with a different pairing token " +
                "(different TABTETHER_HOME or TABTETHER_TOKEN). Use the same token, or another --port."
              : `busy: Port ${this.port} is in use by a program that is not tabtether. Use --port <n> and set the same port in the extension.`;
          resolve(false);
          return;
        }
        this.onHubLost(ws);
      });
      ws.on("error", () => {}); // "close" follows.
    });
  }

  private onHubLost(ws: WebSocket): void {
    if (this.hub !== ws) return;
    this.hub = null;
    this.mode = null;
    rejectAll(this.hubPending, "The tabtether hub (another agent session) exited mid-action. Try again.");
    // Take over the port promptly so the extension finds a hub again.
    if (!this.closing) setTimeout(() => void this.start(), 50 + Math.random() * 250);
  }

  // ---------------- shared ----------------

  private tokenMatches(candidate: unknown): boolean {
    if (typeof candidate !== "string") return false;
    const a = Buffer.from(candidate);
    const b = Buffer.from(this.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  // 90 s by default: a call can wait up to 60 s while the user decides whether to allow a new site.
  async call<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 90_000): Promise<T> {
    await this.start();
    if (this.mode === "hub") {
      return (await this.dispatch(method, { ...params, session: this.session }, timeoutMs)) as T;
    }
    if (this.mode === "client" && this.hub) {
      const hub = this.hub;
      const id = this.nextHubId++;
      return (await request(this.hubPending, id, method, timeoutMs + EXTENSION_WAIT_MS + 2_000, () =>
        hub.send(JSON.stringify({ id, method, params, timeoutMs })),
      )) as T;
    }
    throw new Error((this.lastError ?? "Could not reach the browser.").replace(/^(busy|fatal): /, ""));
  }

  close(): void {
    this.closing = true;
    this.hub?.close();
    for (const agent of this.agents.keys()) agent.close(1001, "hub exiting");
    this.extension?.close(1001, "hub exiting");
    this.wss?.close();
  }
}

function sanitizeSession(s: Session): Session {
  return { id: String(s.id).slice(0, 32), client: String(s.client || "agent").slice(0, 60) };
}

function send(ws: WebSocket, msg: unknown): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function request(pending: Map<number, Pending>, id: number, method: string, timeoutMs: number, sendFn: () => void) {
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    sendFn();
  });
}

function settle(pending: Map<number, Pending>, raw: string): void {
  let msg: { id?: number; result?: unknown; error?: string };
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (typeof msg.id !== "number") return;
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  clearTimeout(p.timer);
  if (msg.error) p.reject(new Error(msg.error));
  else p.resolve(msg.result);
}

function rejectAll(pending: Map<number, Pending>, message: string): void {
  for (const [id, p] of pending) {
    clearTimeout(p.timer);
    p.reject(new Error(message));
    pending.delete(id);
  }
}
