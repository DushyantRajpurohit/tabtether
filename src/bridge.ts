import { timingSafeEqual } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";

const PROTOCOL_VERSION = 1;
const HELLO_TIMEOUT_MS = 5_000;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Local WebSocket endpoint the browser extension connects to.
 * Only chrome-extension:// origins that present the pairing token are accepted,
 * so a web page that tries ws://127.0.0.1 cannot drive the browser.
 */
export class Bridge {
  private wss: WebSocketServer | null = null;
  private socket: WebSocket | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private connectWaiters: Array<() => void> = [];
  private listenError: string | null = null;
  private starting: Promise<void> | null = null;

  constructor(
    private readonly token: string,
    readonly port: number,
  ) {}

  /** Try to listen. Never throws: a busy port is reported on each tool call and retried. */
  start(): Promise<void> {
    if (this.wss) return Promise.resolve();
    if (this.starting) return this.starting;
    this.starting = new Promise<void>((resolve) => {
      const wss = new WebSocketServer({
        host: "127.0.0.1",
        port: this.port,
        maxPayload: 64 * 1024 * 1024,
        verifyClient: (info: { origin: string }) =>
          typeof info.origin === "string" && info.origin.startsWith("chrome-extension://"),
      });
      wss.once("listening", () => {
        this.wss = wss;
        this.listenError = null;
        wss.on("connection", (ws) => this.onConnection(ws));
        resolve();
      });
      wss.once("error", (err: NodeJS.ErrnoException) => {
        this.listenError =
          err.code === "EADDRINUSE"
            ? `Port ${this.port} is already in use, probably by another tabtether server ` +
              `(another agent session). Close it, or run this one with --port <n> and set the same port in the extension.`
            : `Could not listen on 127.0.0.1:${this.port}: ${err.message}`;
        wss.close();
        resolve();
      });
    }).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  private onConnection(ws: WebSocket): void {
    const helloTimer = setTimeout(() => ws.close(4000, "hello timeout"), HELLO_TIMEOUT_MS);
    ws.once("message", (data) => {
      clearTimeout(helloTimer);
      let hello: { type?: string; token?: string; version?: number };
      try {
        hello = JSON.parse(String(data));
      } catch {
        ws.close(4000, "bad hello");
        return;
      }
      if (hello.type !== "hello" || !this.tokenMatches(hello.token)) {
        ws.close(4001, "bad token");
        return;
      }
      if (this.socket && this.socket !== ws) this.socket.close(4002, "replaced by a newer connection");
      this.socket = ws;
      ws.send(JSON.stringify({ type: "welcome", version: PROTOCOL_VERSION }));
      ws.on("message", (raw) => this.onMessage(String(raw)));
      ws.on("close", () => {
        if (this.socket !== ws) return;
        this.socket = null;
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error("The browser extension disconnected."));
          this.pending.delete(id);
        }
      });
      for (const wake of this.connectWaiters.splice(0)) wake();
    });
  }

  private tokenMatches(candidate: unknown): boolean {
    if (typeof candidate !== "string") return false;
    const a = Buffer.from(candidate);
    const b = Buffer.from(this.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private onMessage(raw: string): void {
    let msg: { id?: number; result?: unknown; error?: string };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error));
    else p.resolve(msg.result);
  }

  private async waitForExtension(ms: number): Promise<void> {
    if (this.connected) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.connectWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
    await this.start();
    if (this.listenError) throw new Error(this.listenError);
    // The extension's service worker reconnects on a timer, so give it a moment.
    await this.waitForExtension(4_000);
    if (!this.socket || !this.connected) {
      throw new Error(
        "The tabtether extension is not connected. Make sure Chrome is open with the extension installed, " +
          "and that the token from `npx tabtether token` is pasted into the extension popup.",
      );
    }
    const id = this.nextId++;
    const socket = this.socket;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs / 1000}s`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.socket?.close();
    this.wss?.close();
  }
}
