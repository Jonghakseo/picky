/**
 * Pages in an ordinary browser: a loopback server that hands out a static folder and the page protocol over a WebSocket. For
 * development and for the desktop mode without a shell.
 *
 * Everything a page can do here acts with the user's full rights, so the door is narrow. A one-time link
 * (`LocalOpenTokens`, as the phone gateway's "Open in browser") signs one browser tab in with two secrets:
 * - an HttpOnly cookie, without which no file is served and no socket opens. Browsers send it to every port of 127.0.0.1, so
 *   another local server can read it, and it is not enough by itself;
 * - a page key in `sessionStorage`, which is kept per port. A socket must name it in its first message before it reaches
 *   client-core.
 * A file outside the static folder needs its `fileId` as well, which only a page is told.
 * Both end after `SESSION_IDLE_MS` without use. The `Host` header must be this server's own address, which stops a foreign name
 * that resolves to 127.0.0.1, and a socket must come from this server's own origin. The Host's token stays in client-core.
 *
 * Anybody on this computer can send a request here, so no request may end the process: whatever cannot be read is answered 400.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";
import { WebSocketServer, type WebSocket } from "ws";
import { parseCookies } from "@src/gateway/http/request-context";
import { PREVIEW_CONTENT_TYPES } from "@src/gateway/file-service";
import { PREVIEW_DOCUMENT_CSP, PREVIEW_PDF_CSP, sendBytes, writeHead } from "@src/gateway/http/responses";
import { StaticSite } from "@src/gateway/http/static-files";
import { LocalOpenTokens } from "@src/gateway/local-open";
import type { ClientCore } from "../client-core";
import { FileRefusal } from "../files";
import { PAGE_KEY_STORAGE } from "../page/client";
import { THEME_IMAGES_PATH } from "../theme-images";

const OPEN_PATH = "/open";
/** A file a page asked for with `file.describe`, by its `fileId`. */
const FILES_PATH = "/files/";
export const PAGE_SOCKET_PATH = "/pages";
/** A page of the static folder and what it is about, as `URLSearchParams` writes it: `hub.html`, `review.html?sessionId=a`. It goes into a script. */
export const PAGE_ADDRESS = /^[\w-]{1,100}\.html(?:\?[\w.*%&=+-]{0,2000})?$/;
const MAX_SESSIONS = 32;
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
const SIGN_IN_TIMEOUT_MS = 10_000;
/** The page has to be opened from a new link. */
const NOT_SIGNED_IN_CLOSE_CODE = 4401;
/** A page sends text the user typed or pasted, never files. */
const MAX_INBOUND_BYTES = 8 * 1024 * 1024;

interface Session {
  key: string;
  usedAt: number;
  /** Sockets signed in with it. A page that is open is in use, however quiet. */
  open: number;
}

export class PageServer {
  private readonly tokens: LocalOpenTokens;
  private readonly sessions = new Map<string, Session>();
  private readonly site: StaticSite;
  private readonly sockets: WebSocketServer;
  private readonly server: Server;
  private authority = "";

  constructor(private readonly core: Pick<ClientCore, "connectPage" | "files" | "themeImages">, pageRoot: string, private readonly now: () => number = Date.now) {
    this.tokens = new LocalOpenTokens(now);
    this.site = new StaticSite(pageRoot);
    this.sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_INBOUND_BYTES, perMessageDeflate: false });
    this.server = createServer((request, response) => void this.serve(request, response));
    this.server.on("upgrade", (request, socket, head) => {
      socket.on("error", () => socket.destroy());
      try {
        this.upgrade(request, socket, head);
      } catch {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      }
    });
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

  /** A link that signs one browser in, once, within a minute, and opens `page`: without one the folder's first page. */
  issueLink(page?: string): string {
    if (page !== undefined && !PAGE_ADDRESS.test(page)) throw new Error("This is not the address of a page.");
    const query = new URLSearchParams({ token: this.tokens.issue(), ...(page === undefined ? {} : { page }) });
    return `${this.origin}${OPEN_PATH}?${query.toString()}`;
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

  /** The live session of the request's cookie; using it keeps it alive. */
  private sessionOf(request: IncomingMessage): Session | undefined {
    const id = parseCookies(request.headers.cookie)[this.cookieName];
    const session = id === undefined ? undefined : this.sessions.get(id);
    if (!id || !session) return undefined;
    if (session.open === 0 && this.now() - session.usedAt >= SESSION_IDLE_MS) {
      this.sessions.delete(id);
      return undefined;
    }
    session.usedAt = this.now();
    return session;
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const method = request.method ?? "GET";
      if (request.headers.host !== this.authority) return refuse(response, 421, "Wrong host");
      if (method !== "GET" && method !== "HEAD") return refuse(response, 405, "Method not allowed");
      const url = new URL(request.url ?? "/", this.origin);
      if (url.pathname === OPEN_PATH && method === "GET") return this.signIn(url.searchParams, response);
      if (!this.sessionOf(request)) return refuse(response, 403, "Open this page from Picky again: the link works once.");
      if (url.pathname.startsWith(FILES_PATH)) return await this.serveFile(url.pathname.slice(FILES_PATH.length), response);
      if (url.pathname.startsWith(THEME_IMAGES_PATH)) return this.serveThemeImage(url.pathname.slice(THEME_IMAGES_PATH.length), response);
      await this.site.serve(response, url.pathname, this.authority, method, request.headers);
    } catch {
      if (response.headersSent) response.destroy();
      else refuse(response, 400, "Unreadable request");
    }
  }

  /** Never as a document of this origin: a report the agent wrote could otherwise use the page's session. */
  private async serveFile(fileId: string, response: ServerResponse): Promise<void> {
    let file;
    try {
      file = await this.core.files.open(fileId);
    } catch (error) {
      if (error instanceof FileRefusal) return refuse(response, error.code === "tooLarge" ? 413 : 404, error.message);
      throw error;
    }
    writeHead(response, 200, {
      "Content-Type": file.mime ?? PREVIEW_CONTENT_TYPES[file.kind],
      "Content-Length": file.size,
      "Content-Disposition": `${file.kind === "binary" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "Content-Security-Policy": file.kind === "pdf" ? PREVIEW_PDF_CSP : PREVIEW_DOCUMENT_CSP,
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "no-store",
    });
    // `end` keeps a file that grows meanwhile within the length that was announced.
    if (file.size === 0) {
      await file.handle.close();
      response.end();
    } else await pipeline(file.handle.createReadStream({ end: file.size - 1 }), response);
  }

  /** Its name says its content, so a page may keep it. */
  private serveThemeImage(name: string, response: ServerResponse): void {
    const image = this.core.themeImages.file(name);
    if (!image) return refuse(response, 404, "This image is not of the theme in use.");
    sendBytes(response, 200, image, "image/png", { "Cache-Control": "private, max-age=31536000, immutable", "Cross-Origin-Resource-Policy": "same-origin" });
  }

  private signIn(link: URLSearchParams, response: ServerResponse): void {
    if (!this.tokens.consume(link.get("token") ?? "")) return refuse(response, 403, "Open this page from Picky again: the link works once.");
    const id = randomBytes(32).toString("base64url");
    const key = randomBytes(32).toString("base64url");
    const page = link.get("page") ?? "";
    const nonce = randomBytes(16).toString("base64url");
    this.sessions.set(id, { key, usedAt: this.now(), open: 0 });
    if (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value!);
    // The document itself moves on to the page: a redirect from another site's link would not carry a Strict cookie.
    const script = `sessionStorage.setItem(${JSON.stringify(PAGE_KEY_STORAGE)}, ${JSON.stringify(key)}); location.replace(${JSON.stringify(`/${PAGE_ADDRESS.test(page) ? page : ""}`)});`;
    sendBytes(response, 200, Buffer.from(`<!doctype html><script nonce="${nonce}">${script}</script>`), "text/html; charset=utf-8", {
      "Set-Cookie": `${this.cookieName}=${id}; Path=/; HttpOnly; SameSite=Strict`,
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
    });
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const isPageSocket = new URL(request.url ?? "/", this.origin).pathname === PAGE_SOCKET_PATH;
    const session = this.sessionOf(request);
    if (!isPageSocket || !session || request.headers.host !== this.authority || request.headers.origin !== this.origin) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    this.sockets.handleUpgrade(request, socket, head, (page) => this.awaitSignIn(page, session));
  }

  private awaitSignIn(socket: WebSocket, session: Session): void {
    const refuseSocket = (): void => socket.close(NOT_SIGNED_IN_CLOSE_CODE, "not signed in");
    const timer = setTimeout(refuseSocket, SIGN_IN_TIMEOUT_MS);
    socket.on("close", () => clearTimeout(timer));
    socket.on("error", () => socket.terminate());
    socket.once("message", (data) => {
      clearTimeout(timer);
      if (isSignIn(data.toString(), session.key)) this.attach(socket, session);
      else refuseSocket();
    });
  }

  private attach(socket: WebSocket, session: Session): void {
    session.open += 1;
    const page = this.core.connectPage({
      send: (text) => { if (socket.readyState === socket.OPEN) socket.send(text); },
      bufferedBytes: () => socket.bufferedAmount,
    });
    socket.on("message", (data) => page.receive(data.toString()));
    socket.on("close", () => {
      session.open -= 1;
      session.usedAt = this.now();
      page.close();
    });
  }
}

function isSignIn(text: string, key: string): boolean {
  let message: { type?: unknown; key?: unknown } | null;
  try {
    message = JSON.parse(text) as { type?: unknown; key?: unknown } | null;
  } catch {
    return false;
  }
  if (message?.type !== "signIn" || typeof message.key !== "string") return false;
  const given = Buffer.from(message.key);
  const expected = Buffer.from(key);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function refuse(response: ServerResponse, status: number, message: string): void {
  sendBytes(response, status, Buffer.from(`${message}\n`), "text/plain; charset=utf-8");
}
