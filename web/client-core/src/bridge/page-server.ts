/**
 * Pages in an ordinary browser: a loopback server that hands out a static folder and the page protocol over a WebSocket. For
 * development and for the desktop mode without a shell.
 *
 * Everything a page can do here acts with the user's full rights, so the door is narrow. A one-time link
 * (`LocalOpenTokens`, as the phone gateway's "Open in browser") sets an HttpOnly session cookie, and nothing is served without
 * it. The `Host` header must be this server's own address, which stops a foreign name that resolves to 127.0.0.1, and a socket
 * must come from this server's own origin. The Host's token stays in client-core.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { parseCookies } from "@src/gateway/http/request-context";
import { sendBytes } from "@src/gateway/http/responses";
import { StaticSite } from "@src/gateway/http/static-files";
import { LocalOpenTokens } from "@src/gateway/local-open";
import type { ClientCore } from "../client-core";

const OPEN_PATH = "/open";
export const PAGE_SOCKET_PATH = "/pages";
const MAX_SESSIONS = 32;
/** A page sends text the user typed or pasted, never files. */
const MAX_INBOUND_BYTES = 8 * 1024 * 1024;

export class PageServer {
  private readonly tokens: LocalOpenTokens;
  private readonly sessions = new Set<string>();
  private readonly site: StaticSite;
  private readonly sockets: WebSocketServer;
  private readonly server: Server;
  private authority = "";

  constructor(private readonly core: Pick<ClientCore, "connectPage">, pageRoot: string, now: () => number = Date.now) {
    this.tokens = new LocalOpenTokens(now);
    this.site = new StaticSite(pageRoot);
    this.sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_INBOUND_BYTES, perMessageDeflate: false });
    this.server = createServer((request, response) => void this.serve(request, response));
    this.server.on("upgrade", (request, socket, head) => this.upgrade(request, socket, head));
  }

  /** Listens on a free loopback port and returns the origin. */
  async start(): Promise<string> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    const address = this.server.address();
    if (typeof address !== "object" || address === null) throw new Error("the page server has no port");
    this.authority = `127.0.0.1:${address.port}`;
    return this.origin;
  }

  /** A link that signs one browser in, once, within a minute. */
  issueLink(): string {
    return `${this.origin}${OPEN_PATH}?token=${this.tokens.issue()}`;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets.clients) socket.terminate();
    this.sockets.close();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private get origin(): string {
    return `http://${this.authority}`;
  }

  /** Named by port: cookies are shared by every port of 127.0.0.1, and two client-cores may run. */
  private get cookieName(): string {
    return `picky_page_${this.authority.split(":")[1]}`;
  }

  private signedIn(request: IncomingMessage): boolean {
    const session = parseCookies(request.headers.cookie)[this.cookieName];
    return session !== undefined && this.sessions.has(session);
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? "GET";
    if (request.headers.host !== this.authority) return refuse(response, 421, "Wrong host");
    if (method !== "GET" && method !== "HEAD") return refuse(response, 405, "Method not allowed");
    const url = new URL(request.url ?? "/", this.origin);
    if (url.pathname === OPEN_PATH && method === "GET") return this.signIn(url.searchParams.get("token") ?? "", response);
    if (!this.signedIn(request)) return refuse(response, 403, "Open this page from Picky again: the link works once.");
    try {
      await this.site.serve(response, url.pathname, this.authority, method, request.headers);
    } catch {
      if (response.headersSent) response.destroy();
      else refuse(response, 500, "The page could not be read");
    }
  }

  private signIn(token: string, response: ServerResponse): void {
    if (!this.tokens.consume(token)) return refuse(response, 403, "Open this page from Picky again: the link works once.");
    const session = randomBytes(32).toString("base64url");
    this.sessions.add(session);
    if (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.values().next().value!);
    // A redirect from another site's link would not carry a Strict cookie; a navigation started by this document does.
    sendBytes(response, 200, Buffer.from('<!doctype html><meta http-equiv="refresh" content="0;url=/">'), "text/html; charset=utf-8", {
      "Set-Cookie": `${this.cookieName}=${session}; Path=/; HttpOnly; SameSite=Strict`,
    });
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => socket.destroy());
    const allowed = request.headers.host === this.authority && request.headers.origin === this.origin && this.signedIn(request);
    if (!allowed || new URL(request.url ?? "/", this.origin).pathname !== PAGE_SOCKET_PATH) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    this.sockets.handleUpgrade(request, socket, head, (page) => this.attach(page));
  }

  private attach(socket: WebSocket): void {
    const page = this.core.connectPage({
      send: (text) => { if (socket.readyState === socket.OPEN) socket.send(text); },
      bufferedBytes: () => socket.bufferedAmount,
    });
    socket.on("message", (data) => page.receive(data.toString()));
    socket.on("close", () => page.close());
    socket.on("error", () => socket.terminate());
  }
}

function refuse(response: ServerResponse, status: number, message: string): void {
  sendBytes(response, status, Buffer.from(`${message}\n`), "text/plain; charset=utf-8");
}
