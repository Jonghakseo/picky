/**
 * `/api/*` (docs/remote-pwa-implementation.md 2.2).
 *
 * Shape of every handler: authenticate the cookie, check same-origin for
 * anything that changes state, enforce the body limit, then do the work. The
 * gate order matters, which is why it lives in one place instead of per route.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { readFile, rm, stat } from "node:fs/promises";
import type { AuditRecorder } from "./audit.js";
import { hashDeviceToken, type DeviceRecord } from "./device-store.js";
import type { GatewayCore } from "./core.js";
import { REMOTE_LIMITS } from "../remote/constants.js";
import {
  RemotePairRequestSchema,
  RemotePairTicketSchema,
  type RemotePairPendingResponse,
  type RemotePairWaitResponse,
  RemotePushPreferencesSchema,
  RemotePushSubscriptionSchema,
  type RemoteDictationResponse,
  type RemoteMeResponse,
  type RemotePushPreferences,
} from "../remote/protocol.js";
import {
  CLEAR_CACHE_HEADERS,
  fileEtag,
  matchesIfNoneMatch,
  PREVIEW_DOCUMENT_CSP,
  PREVIEW_PDF_CSP,
  remoteError,
  sendBytes,
  sendError,
  sendJson,
  sendNotModified,
} from "./http/responses.js";
import type { RevokedReason } from "./revoked-devices.js";
import { checkSameOrigin, deviceCookie, deviceTokenOf, clearedDeviceCookie, isLocalHost, isLoopbackPeer, requestHostOf, type RequestFacts } from "./http/request-context.js";
import { browserNameOf, browserSummaryOf } from "./local-open.js";
import { pairingTrust, requestIngress } from "./ingress.js";
import { PAIRING_APPROVAL_FEATURE, PAIRING_APPROVAL_WAIT_HOLD_MS, type PairingApprovalRequest, type PairingIngress } from "./pairing-approval.js";
import { normalizePairingCode } from "./pairing.js";
import type { GatewayToHubMessage } from "../remote/hub-protocol.js";
import { describeFile, PREVIEW_CONTENT_TYPES, sniffImageMime, MAX_PREVIEW_IMAGE_BYTES } from "./file-service.js";
import { isAllowedPushEndpoint } from "./push/sender.js";
import { UploadRejected, UploadTooLarge } from "./uploads.js";
import { dataPath, ensureDirectory, randomId, writeFileAtomic } from "./storage.js";
import { errorMessage, logGateway } from "./log.js";
import { z } from "zod";

/**
 * A Mac file is asked for again every time: the agent may rewrite a report or an image at the same path, and the phone
 * must show it at once. A file that did not change costs a 304 with no body. Cookie and reference checks run on every
 * one of those requests, and an unpaired device's cache is cleared (`CLEAR_CACHE_HEADERS`).
 */
export const FILE_RAW_CACHE_CONTROL = "private, no-cache";
/** An upload never changes under its id, and is deleted after `UPLOAD_RETENTION_MS` (7 days). */
export const UPLOAD_CACHE_CONTROL = "private, max-age=604800, immutable";

/** Body of DELETE /api/push/subscription; optional because the browser may have dropped the subscription already. */
const PushEndpointBodySchema = z.object({ endpoint: z.string().url().max(2048) });

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "invalid";
  }
}

type ApiHandler = (request: IncomingMessage, response: ServerResponse, facts: RequestFacts) => void | Promise<void>;

export class ApiRouter {
  constructor(private readonly core: GatewayCore) {}

  async handle(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const retryAfterSeconds = this.core.lockout.retryAfterSeconds(facts.clientIp);
    if (retryAfterSeconds !== undefined) {
      sendRateLimited(response, retryAfterSeconds);
      return;
    }
    if (facts.method !== "GET" && facts.method !== "HEAD") {
      const origin = checkSameOrigin(request);
      if (!origin.ok) {
        // 403 like the WebSocket upgrade: the caller may well be authenticated,
        // the request just did not come from this app's own pages.
        sendJson(response, 403, { error: remoteError("unauthorized", "Cross-origin requests are not allowed.") });
        return;
      }
    }

    // Locked (`remote-lock.ts`): every route but the Mac's own "Open in browser" link, which lands on the app's lock screen.
    if (this.core.remoteLock.locked && facts.path !== "/api/local-open") {
      request.resume();
      sendError(response, remoteError("remoteLocked", "Remote access is locked. Turn it back on from the Mac."));
      return;
    }

    try {
      await this.route(request, response, facts);
    } catch (error) {
      logGateway("api route failed", { path: facts.path, error: errorMessage(error) });
      if (!response.writableEnded) sendError(response, remoteError("internal", "The gateway could not handle this request."));
    }
  }

  private async route(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const handler = this.handlerFor(facts);
    if (!handler) {
      sendError(response, remoteError("notFound", "Unknown endpoint."));
      return;
    }
    await handler(request, response, facts);
  }

  /** `${METHOD} ${path}` table; the uploads read is the one prefix route. */
  private handlerFor(facts: RequestFacts): ApiHandler | undefined {
    const routes: Record<string, ApiHandler> = {
      "GET /api/me": (request, response, context) => this.me(request, response, context),
      "POST /api/pair": (request, response, context) => this.pair(request, response, context),
      "POST /api/pair/wait": (request, response, context) => this.pairWait(request, response, context),
      "POST /api/pair/cancel": (request, response, context) => this.pairCancel(request, response, context),
      "GET /api/local-open": (request, response, context) => this.localOpen(request, response, context),
      "POST /api/unpair": (request, response, context) => this.unpair(request, response, context),
      "POST /api/lock": (request, response, context) => this.lock(request, response, context),
      "POST /api/uploads": (request, response, context) => this.upload(request, response, context),
      "GET /api/files/meta": (request, response, context) => this.fileMeta(request, response, context),
      "GET /api/files/raw": (request, response, context) => this.fileRaw(request, response, context),
      "POST /api/dictation": (request, response, context) => this.dictation(request, response, context),
      "GET /api/push/key": (request, response, context) => this.pushKey(request, response, context),
      "POST /api/push/subscription": (request, response, context) => this.pushSubscription(request, response, context),
      "DELETE /api/push/subscription": (request, response, context) => this.pushSubscription(request, response, context),
      "POST /api/push/test": (request, response, context) => this.pushTest(request, response, context),
      "GET /api/push/preferences": (request, response, context) => this.pushPreferences(request, response, context),
      "POST /api/push/preferences": (request, response, context) => this.pushPreferences(request, response, context),
    };
    const exact = routes[`${facts.method} ${facts.path}`];
    if (exact) return exact;
    if (facts.method === "GET" && facts.path.startsWith("/api/uploads/")) {
      return (request, response, context) => this.readUpload(request, response, context);
    }
    return undefined;
  }

  /* --------------------------------------------------------------- */
  /* Auth                                                             */
  /* --------------------------------------------------------------- */

  private authenticate(request: IncomingMessage, facts: RequestFacts): DeviceRecord | undefined {
    return this.checkCookie(request, facts).device;
  }

  /**
   * A cookie that matches no device counts as a guess, like a wrong code, but
   * the same cookie counts once per lockout window: a phone left with a cookie
   * from another Mac (or a revoked pairing) sends it on every request, and that
   * is not a new guess. `stale` tells the caller to clear it.
   */
  private checkCookie(request: IncomingMessage, facts: RequestFacts): { device?: DeviceRecord; stale: boolean; revoked?: RevokedReason } {
    const token = deviceTokenOf(request);
    if (!token) return { stale: false };
    const device = this.core.devices.findByToken(token);
    if (device) return { device, stale: false };
    const tokenHash = hashDeviceToken(token);
    // A cookie the gateway itself revoked (inactivity) is not a guess: it is the phone that held it.
    const revoked = this.core.revokedDevices.reasonFor(tokenHash, Date.now());
    if (revoked) return { stale: true, revoked };
    this.recordFailure(facts.clientIp, tokenHash);
    return { stale: true };
  }

  private requireDevice(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): DeviceRecord | undefined {
    const { device, stale } = this.checkCookie(request, facts);
    if (!device) {
      // A cookie no device matches is a pairing that ended (revoked, or another Mac's): drop it and what it cached.
      sendError(
        response,
        remoteError("unauthorized", "This phone is not paired with Picky."),
        stale ? { "Set-Cookie": clearedDeviceCookie(facts.secure), ...CLEAR_CACHE_HEADERS } : {},
      );
    }
    return device;
  }

  /** The device's lines from this request carry where it came from (`AuditLog.forAddress`). */
  private auditFor(request: IncomingMessage, facts: RequestFacts): AuditRecorder {
    const ingress = requestIngress(request, this.core.ingress.current());
    return this.core.audit.forAddress({ ip: facts.clientIp, ...(ingress ? { ingress } : {}) });
  }

  /** Returns the block expiry when this failure started a block. */
  private recordFailure(ip: string, key?: string): number | undefined {
    const blockedUntil = this.core.lockout.recordFailure(ip, key);
    if (blockedUntil) this.core.audit.record({ action: "lockout", ip, untilMs: blockedUntil });
    return blockedUntil;
  }

  /* --------------------------------------------------------------- */
  /* Routes                                                           */
  /* --------------------------------------------------------------- */

  private me(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): void {
    const { device, stale, revoked } = this.checkCookie(request, facts);
    // The Mac name often contains the owner's name; only paired devices see it.
    const macName = device ? this.core.hub.hello?.macName : undefined;
    const body: RemoteMeResponse = {
      paired: device !== undefined,
      ...(device ? { device: { id: device.id, name: device.name } } : {}),
      ...(macName ? { macName } : {}),
      insecure: !facts.secure,
      // Only to the cookie that device held: the phone says why it has to pair again.
      ...(revoked ? { revoked } : {}),
    };
    // A cookie no device matches (another Mac, a revoked pairing) is dropped, so
    // the next launch does not send it again.
    sendJson(response, 200, body, stale ? { "Set-Cookie": clearedDeviceCookie(facts.secure), ...CLEAR_CACHE_HEADERS } : {});
  }

  private async pair(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const body = await readJsonBody(request);
    const parsed = RemotePairRequestSchema.safeParse(body);
    if (!parsed.success) {
      sendError(response, remoteError("invalid", "Enter the code shown on the Mac."));
      return;
    }
    if (!this.core.hub.connected || !this.core.hub.hello) {
      // A code lives only while the app shows it, and only the app can confirm the device; with the app gone (a gateway
      // the background Host runs), or back on a socket that has not said what it can do yet (no `hub.hello`), the code is
      // not even looked at, so it is neither spent nor guessed at, and never paired without the question.
      sendError(response, remoteError("macOffline", "Open Picky on the Mac to connect this device."));
      return;
    }
    const check = this.core.pairing.check(parsed.data.code);
    if (!check.ok && check.reason === "noCode" && this.answerContestedCode(response, facts, parsed.data.code, parsed.data.deviceName)) return;
    if (!check.ok) {
      // Only a wrong code is a guess. With no code showing (none started, or it
      // expired) nothing can match, so the attempt reveals nothing and costs
      // the IP nothing; the per-code limit still ends a code after five misses.
      const guessed = check.reason === "wrong" || check.reason === "exhausted";
      const blockedUntil = guessed ? this.recordFailure(facts.clientIp) : undefined;
      this.core.audit.record({ action: "pair.attempt", ip: facts.clientIp, ok: false, reason: check.reason, deviceName: parsed.data.deviceName });
      if (check.reason === "exhausted") this.core.hub.send({ type: "gateway.pairing.ended", reason: "exhausted" });
      const retryAfterSeconds = blockedUntil !== undefined ? this.core.lockout.retryAfterSeconds(facts.clientIp) : undefined;
      if (retryAfterSeconds !== undefined) {
        sendRateLimited(response, retryAfterSeconds);
        return;
      }
      sendError(response, {
        ...remoteError(check.reason === "wrong" ? "invalid" : "rejected", pairingFailureMessage(check.reason)),
        reason: check.reason,
      });
      return;
    }

    this.core.lockout.recordSuccess(facts.clientIp);
    this.core.audit.record({ action: "pair.attempt", ip: facts.clientIp, ok: true, deviceName: parsed.data.deviceName });
    await this.pairOrAsk(request, response, facts, parsed.data.deviceName, parsed.data.code);
  }

  /**
   * The code of the request waiting on the Mac, entered again: most likely the real phone, after someone who saw the Mac's
   * screen typed it first. The phone is told so (`codeTaken`) instead of "no code", and the Mac's request says another
   * device entered the same code while the person can still decline. Only the one spent code matches, so a guesser learns
   * nothing it did not type; like any code sent while none is showing, it is not a lockout strike.
   */
  private answerContestedCode(response: ServerResponse, facts: RequestFacts, code: string, deviceName: string): boolean {
    const contested = this.core.pairingApprovals.contest(normalizePairingCode(code));
    if (!contested) return false;
    this.core.audit.record({ action: "pair.attempt", ip: facts.clientIp, ok: false, reason: "codeTaken", deviceName });
    if (contested.undecided) this.core.hub.send(approvalMessage(contested.request));
    sendError(response, { ...remoteError("rejected", "Another device already entered this code."), reason: "codeTaken" });
    return true;
  }

  /** A right code: pair now, or ask the Mac first (docs/remote-pwa-implementation.md 2.3, "Pairing approval"). */
  private async pairOrAsk(request: IncomingMessage, response: ServerResponse, facts: RequestFacts, deviceName: string, code: string): Promise<void> {
    // A browser on this Mac that typed the code itself is still this Mac's browser.
    const local = isLoopbackPeer(request);
    const browser = browserSummaryOf(headerOf(request, "user-agent"));
    // Read the settings now, not the copy of up to 5 s ago: a switch just turned off must not let this device skip the question.
    this.core.ingress.refreshNow();
    const entrance = this.core.ingress.current();
    const trust = pairingTrust(request, entrance, this.core.ingress.trustsNetworkPairing());
    const asks = this.core.hub.supports(PAIRING_APPROVAL_FEATURE);
    if (asks && !trust.trusted) {
      // The code is spent; the device waits for Connect on the Mac (docs/remote-pwa-implementation.md 2.3).
      const ingress: PairingIngress | undefined = requestIngress(request, entrance);
      const { ticket, request: pending } = this.core.pairingApprovals.open({
        deviceName,
        local,
        browser,
        ...(ingress ? { ingress } : {}),
        clientIp: facts.clientIp,
      }, normalizePairingCode(code));
      const expiresAt = new Date(pending.expiresAtMs).toISOString();
      this.core.audit.record({
        action: "pair.approval", result: "pending", requestId: pending.requestId, ip: facts.clientIp,
        ...(ingress ? { ingress } : {}), browser, deviceName: pending.deviceName,
      });
      this.core.hub.send(approvalMessage(pending));
      const body: RemotePairPendingResponse = { paired: false, approval: { ticket, confirmCode: pending.confirmCode, expiresAt } };
      sendJson(response, 202, body);
      return;
    }
    // An app that cannot ask (one from before the approval) pairs as before; so does a trusted network the user chose.
    const via = asks ? "trustedNetwork" : "notAsked";
    const ingress = trust.trusted ? trust.via : undefined;
    const { device, token } = await this.core.addPairedDevice(deviceName, local, facts.clientIp, { via, browser, ...(ingress ? { ingress } : {}) });
    sendJson(response, 200, { paired: true, device: { id: device.id, name: device.name } }, {
      "Set-Cookie": deviceCookie(token, facts.secure),
    });
  }

  /**
   * The phone waits here for the Mac's answer with the ticket from `/api/pair`. Held up to
   * `PAIRING_APPROVAL_WAIT_HOLD_MS`; Connect on the Mac answers a held wait at once, with the device cookie (the same one
   * again for a wait with the same ticket within `PAIRING_APPROVAL_CLAIM_MS`, in case the answer was lost). An unknown
   * ticket is not a lockout strike: it is 32 random bytes, and a phone that reloads simply has none.
   */
  private async pairWait(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const parsed = RemotePairTicketSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      sendError(response, remoteError("invalid", "Missing pairing ticket."));
      return;
    }
    const answer = await this.core.pairingApprovals.wait(parsed.data.ticket, PAIRING_APPROVAL_WAIT_HOLD_MS, {
      isOpen: () => !response.destroyed && !response.writableEnded,
      onClose: (callback) => response.once("close", callback),
    });
    if (response.destroyed) return;
    if (answer.state === "approved") {
      const { device, token } = answer.paired;
      const body: RemotePairWaitResponse = { state: "approved", device: { id: device.id, name: device.name } };
      sendJson(response, 200, body, { "Set-Cookie": deviceCookie(token, facts.secure), "Cache-Control": "no-store" });
      return;
    }
    const body: RemotePairWaitResponse = answer.state === "pending"
      ? { state: "pending", confirmCode: answer.confirmCode, expiresAt: new Date(answer.expiresAtMs).toISOString() }
      : { state: answer.state };
    sendJson(response, 200, body, { "Cache-Control": "no-store" });
  }

  /** The phone's Cancel while it waits. Answers the same whether or not the ticket was waiting. */
  private async pairCancel(request: IncomingMessage, response: ServerResponse, _facts: RequestFacts): Promise<void> {
    const parsed = RemotePairTicketSchema.safeParse(await readJsonBody(request));
    if (parsed.success) this.core.pairingApprovals.withdraw(parsed.data.ticket);
    sendJson(response, 200, { state: "withdrawn" });
  }

  /**
   * "Open in browser" from the Mac. The token came over the hub socket and is
   * single-use; only a loopback peer with a loopback Host may spend it, so the
   * link cannot sign in anything that reaches the gateway through a tunnel.
   * An already-paired browser keeps its device and just lands in the app.
   */
  private async localOpen(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    if (!isLoopbackPeer(request) || !isLocalHost(requestHostOf(request))) {
      sendJson(response, 403, { error: remoteError("unauthorized", "This link only opens on the Mac itself.") });
      return;
    }
    const redirect = (cookie?: string): void => {
      response.writeHead(303, { Location: "/", "Cache-Control": "no-store", ...(cookie ? { "Set-Cookie": cookie } : {}) });
      response.end();
    };
    const token = facts.url.searchParams.get("token") ?? "";
    // Locked: no device is added and the link is not spent; the app opens on its lock screen.
    if (this.core.remoteLock.locked) {
      redirect();
      return;
    }
    if (!token || !this.core.localOpen.consume(token)) {
      // Not a lockout strike: a spent link reopened from browser history is
      // ordinary, and a 24-byte token is not guessable. It just signs nothing in.
      this.core.audit.record({ action: "localOpen", ip: facts.clientIp, ok: false });
      redirect();
      return;
    }
    const existing = this.authenticate(request, facts);
    if (existing) {
      this.core.audit.record({ action: "localOpen", ip: facts.clientIp, ok: true, deviceId: existing.id });
      redirect();
      return;
    }
    const { device, token: deviceToken } = await this.core.devices.add(browserNameOf(headerOf(request, "user-agent")), { local: true, ip: facts.clientIp });
    this.core.audit.record({ action: "localOpen", ip: facts.clientIp, ok: true, deviceId: device.id, deviceName: device.name });
    this.core.publishDevices();
    redirect(deviceCookie(deviceToken, facts.secure));
  }

  private async unpair(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const device = this.requireDevice(request, response, facts);
    if (!device) return;
    await this.core.revokeDevice(device.id, "device");
    sendJson(response, 200, { paired: false }, { "Set-Cookie": clearedDeviceCookie(facts.secure), ...CLEAR_CACHE_HEADERS });
  }

  /**
   * "Lock remote access" from a paired device's settings (docs/remote-pwa-plan.md decision 26). No extra check: it only
   * takes access away, and it is for a hurry. The device itself is locked out with every other one.
   */
  private async lock(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const device = this.requireDevice(request, response, facts);
    if (!device) return;
    request.resume();
    const ingress = requestIngress(request, this.core.ingress.current());
    const outcome = await this.core.lockRemote({
      kind: "device", deviceId: device.id, deviceName: device.name, ip: facts.clientIp, ...(ingress ? { ingress } : {}),
    });
    if (outcome === "locked" || outcome === "already" || outcome === "lockedUnsaved") {
      // `notSaved`: locked now, but a restart of the Mac could lift it; the lock screen says to check the Mac.
      const reason = outcome === "lockedUnsaved" || this.core.remoteLock.unsaved ? { reason: "notSaved" } : {};
      sendError(response, { ...remoteError("remoteLocked", "Remote access is locked. Turn it back on from the Mac."), ...reason });
      return;
    }
    // An app that cannot turn it back on is connected (a version handover); the web being off cannot reach here.
    sendError(response, { ...remoteError("rejected", "Picky on the Mac cannot turn remote access back on yet."), reason: "lockUnavailable" });
  }

  private async upload(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const device = this.requireDevice(request, response, facts);
    if (!device) return;
    const body = await readRawBody(request, REMOTE_LIMITS.uploadBytes);
    if (!body) {
      sendError(response, remoteError("tooLarge", "That file is too large to send."));
      return;
    }
    try {
      const upload = await this.core.uploads.saveAttachment(body, decodedFileName(headerOf(request, "x-file-name")));
      this.auditFor(request, facts).record({ action: "upload", deviceId: device.id, uploadId: upload.uploadId, bytes: upload.size, mime: upload.mime });
      sendJson(response, 200, upload);
    } catch (error) {
      if (error instanceof UploadTooLarge) sendError(response, remoteError("tooLarge", error.message));
      else if (error instanceof UploadRejected) sendError(response, remoteError("unsupported", error.message));
      else throw error;
    }
  }

  private async readUpload(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const device = this.requireDevice(request, response, facts);
    if (!device) return;
    const uploadId = facts.path.slice("/api/uploads/".length);
    const path = await this.core.uploads.pathFor(uploadId);
    const info = path ? await stat(path).catch(() => undefined) : undefined;
    if (!path || !info) {
      sendError(response, remoteError("notFound", "That attachment is no longer available."));
      return;
    }
    const cacheHeaders = { "Cache-Control": UPLOAD_CACHE_CONTROL, ETag: fileEtag(info) };
    if (matchesIfNoneMatch(request.headers["if-none-match"], cacheHeaders.ETag)) {
      sendNotModified(response, cacheHeaders);
      return;
    }
    const bytes = await readFile(path).catch(() => undefined);
    if (!bytes) {
      sendError(response, remoteError("notFound", "That attachment is no longer available."));
      return;
    }
    sendBytes(response, 200, bytes, sniffImageMime(bytes) ?? "application/octet-stream", cacheHeaders);
  }

  private async fileMeta(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const resolved = await this.resolveFileRequest(request, response, facts);
    if (!resolved) return;
    sendJson(response, 200, await describeFile(resolved.path));
  }

  private async fileRaw(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const resolved = await this.resolveFileRequest(request, response, facts);
    if (!resolved) return;
    const description = await describeFile(resolved.path);
    if (description.kind === "directory" || description.kind === "binary") {
      sendError(response, remoteError("unsupported", "This file cannot be previewed on the phone."));
      return;
    }
    if (description.size > MAX_PREVIEW_IMAGE_BYTES) {
      sendError(response, remoteError("tooLarge", "This file is too large to preview."));
      return;
    }
    // HTML and SVG render inside a sandboxed iframe; the policy here is what
    // stops a report the agent wrote from calling back into the gateway. A 304
    // repeats it, so the cached copy is never shown without it.
    const policy = description.kind === "html" || description.kind === "svg"
      ? { "Content-Security-Policy": PREVIEW_DOCUMENT_CSP }
      : description.kind === "pdf"
        ? { "Content-Security-Policy": PREVIEW_PDF_CSP }
        : {};
    const info = await stat(resolved.path);
    const headers = { "Cache-Control": FILE_RAW_CACHE_CONTROL, ETag: fileEtag(info), ...policy };
    if (matchesIfNoneMatch(request.headers["if-none-match"], headers.ETag)) {
      sendNotModified(response, headers);
      return;
    }
    const bytes = await readFile(resolved.path);
    const contentType = description.kind === "image"
      ? sniffImageMime(bytes) ?? "application/octet-stream"
      : PREVIEW_CONTENT_TYPES[description.kind];
    sendBytes(response, 200, bytes, contentType, headers);
  }

  private async resolveFileRequest(
    request: IncomingMessage,
    response: ServerResponse,
    facts: RequestFacts,
  ): Promise<{ path: string } | undefined> {
    const device = this.requireDevice(request, response, facts);
    if (!device) return undefined;
    const sessionId = facts.url.searchParams.get("sessionId") ?? "";
    const requestedPath = facts.url.searchParams.get("path") ?? "";
    const result = requestedPath ? await this.core.resolveRoomFile(sessionId, requestedPath) : undefined;
    if (!result) {
      sendError(response, remoteError("notFound", "That file is not part of this conversation."));
      return undefined;
    }
    this.auditFor(request, facts).record({
      action: "file.read",
      deviceId: device.id,
      sessionId,
      path: requestedPath,
      ok: result.ok,
      ...(result.ok ? {} : { reason: result.reason }),
    });
    if (!result.ok) {
      sendError(response, remoteError("notFound", "That file is not part of this conversation."));
      return undefined;
    }
    return { path: result.path };
  }

  private async dictation(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const device = this.requireDevice(request, response, facts);
    if (!device) return;
    const body = await readRawBody(request, REMOTE_LIMITS.dictationBytes);
    if (!body) {
      sendJson(response, 200, { ok: false, reason: "tooLarge" } satisfies RemoteDictationResponse);
      return;
    }
    // Only Picky.app transcribes. With the app closed while the Host runs on, the phone says to open it; with no Mac at
    // all, that the Mac cannot transcribe (the same reasons `macState().dictation` gives).
    if (!this.core.hub.connected || !this.core.hub.hello) {
      const reason = this.core.roomsReachable() ? "appClosed" : "macUnavailable";
      this.auditFor(request, facts).record({ action: "dictation", deviceId: device.id, bytes: body.byteLength, ok: false, reason });
      sendJson(response, 200, { ok: false, reason } satisfies RemoteDictationResponse);
      return;
    }
    const mime = headerOf(request, "content-type") ?? "audio/mp4";
    const temporaryDirectory = dataPath(this.core.config.dataDir, "tmp");
    await ensureDirectory(temporaryDirectory);
    const filePath = join(temporaryDirectory, `${randomId(9)}.${extensionForAudio(mime)}`);
    await writeFileAtomic(filePath, body);

    try {
      // The timeout comes from hubRequestTimeoutMs: dictation gets more room
      // than the Mac's own budget so the phone sees its answer, not `timeout`.
      const data = await this.core.hub.request(device.id, { type: "dictation.transcribe", filePath, mime });
      const text = (data as { text?: unknown } | undefined)?.text;
      this.auditFor(request, facts).record({ action: "dictation", deviceId: device.id, bytes: body.byteLength, ok: typeof text === "string" });
      sendJson(response, 200, typeof text === "string" && text.trim()
        ? { ok: true, text }
        : { ok: false, reason: "noSpeech" } satisfies RemoteDictationResponse);
    } catch (error) {
      const reason = dictationFailureReason(error);
      this.auditFor(request, facts).record({ action: "dictation", deviceId: device.id, bytes: body.byteLength, ok: false, reason });
      sendJson(response, 200, { ok: false, reason } satisfies RemoteDictationResponse);
    } finally {
      // The hub deletes the file when it succeeds; this covers every other path.
      await rm(filePath, { force: true }).catch(() => {});
    }
  }

  private pushKey(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): void {
    const device = this.requireDevice(request, response, facts);
    if (!device) return;
    sendJson(response, 200, { publicKey: this.core.push.publicKey ?? null });
  }

  private async pushSubscription(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const device = this.requireDevice(request, response, facts);
    if (!device) return;
    const body = await readJsonBody(request);
    if (facts.method === "DELETE") {
      await this.removePushSubscriptions(device.id, body, this.auditFor(request, facts));
      sendJson(response, 200, { subscribed: false });
      return;
    }
    const parsed = RemotePushSubscriptionSchema.safeParse(body);
    if (!parsed.success) {
      sendError(response, remoteError("invalid", "That push subscription is not valid."));
      return;
    }
    const endpointHost = new URL(parsed.data.endpoint).hostname;
    if (!isAllowedPushEndpoint(parsed.data.endpoint)) {
      sendError(response, remoteError("rejected", "That push service is not supported."));
      return;
    }
    await this.core.devices.addSubscription(device.id, parsed.data);
    this.auditFor(request, facts).record({ action: "push.subscribe", deviceId: device.id, endpointHost });
    this.core.publishDevices();
    sendJson(response, 200, { subscribed: true });
  }

  /**
   * DELETE takes `{ endpoint }` when the phone still knows its subscription and
   * nothing when it does not (the browser already dropped it); without an
   * endpoint every subscription of this device goes.
   */
  private async removePushSubscriptions(deviceId: string, body: unknown, audit: AuditRecorder): Promise<void> {
    const endpoint = PushEndpointBodySchema.safeParse(body).data?.endpoint;
    const device = this.core.devices.get(deviceId);
    const endpoints = endpoint ? [endpoint] : (device?.pushSubscriptions.map((subscription) => subscription.endpoint) ?? []);
    for (const target of endpoints) {
      await this.core.devices.removeSubscription(deviceId, target);
      audit.record({ action: "push.unsubscribe", deviceId, endpointHost: hostOf(target) });
    }
    this.core.publishDevices();
  }

  private async pushPreferences(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const device = this.requireDevice(request, response, facts);
    if (!device) return;
    if (facts.method === "POST") {
      const parsed = RemotePushPreferencesSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        sendError(response, remoteError("invalid", "Those notification settings are not valid."));
        return;
      }
      const { whileMacInUse, inbox, alarms } = parsed.data;
      await this.core.devices.setPushWhileMacInUse(device.id, whileMacInUse);
      if (inbox !== undefined || alarms !== undefined) {
        await this.core.devices.setPushKinds(device.id, { ...(inbox !== undefined ? { inbox } : {}), ...(alarms !== undefined ? { alarms } : {}) });
      }
      this.auditFor(request, facts).record({
        action: "push.preferences",
        deviceId: device.id,
        whileMacInUse,
        ...(inbox !== undefined ? { inbox } : {}),
        ...(alarms !== undefined ? { alarms } : {}),
      });
    }
    const current = this.core.devices.get(device.id);
    sendJson(response, 200, {
      whileMacInUse: current?.pushWhileMacInUse === true,
      inbox: current?.pushInbox !== false,
      alarms: current?.pushAlarms !== false,
    } satisfies RemotePushPreferences);
  }

  private async pushTest(request: IncomingMessage, response: ServerResponse, facts: RequestFacts): Promise<void> {
    const device = this.requireDevice(request, response, facts);
    if (!device) return;
    if (!this.core.push.enabled) {
      sendError(response, remoteError("unsupported", "Turn on remote access with a public address first."));
      return;
    }
    const delivered = await this.core.push.notify([device.id], {
      roomId: "main",
      roomTitle: this.core.roomTitle("main"),
      kind: "reply",
      badge: 0,
    });
    sendJson(response, 200, { delivered });
  }
}

/** What the Mac is shown about a request waiting for Connect; sent again, marked `contested`, if its code comes back. */
function approvalMessage(request: PairingApprovalRequest): GatewayToHubMessage {
  return {
    type: "gateway.pairing.approval",
    requestId: request.requestId,
    deviceName: request.deviceName,
    browser: request.browser,
    ...(request.ingress ? { ingress: request.ingress } : {}),
    clientIp: request.clientIp,
    confirmCode: request.confirmCode,
    expiresAt: new Date(request.expiresAtMs).toISOString(),
    ...(request.contested ? { contested: true as const } : {}),
  };
}

/** 429 with how long the block lasts, as `Retry-After` and in the body for the web app. */
function sendRateLimited(response: ServerResponse, retryAfterSeconds: number): void {
  sendError(
    response,
    { ...remoteError("rateLimited", "Too many failed attempts. Try again later."), retryAfterSeconds },
    { "Retry-After": String(retryAfterSeconds) },
  );
}

function pairingFailureMessage(reason: "noCode" | "expired" | "wrong" | "exhausted"): string {
  switch (reason) {
    case "noCode":
      return "Open \"connect a phone\" on the Mac first.";
    case "expired":
      return "That code expired. Get a new one on the Mac.";
    case "exhausted":
      return "Too many wrong codes. Get a new one on the Mac.";
    case "wrong":
      return "That code does not match.";
  }
}

function dictationFailureReason(error: unknown): "macPermission" | "macService" | "macUnavailable" | "noSpeech" | "failed" {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === "macPermission" || code === "macService" || code === "macUnavailable" || code === "noSpeech") return code;
  return "failed";
}

function extensionForAudio(mime: string): string {
  if (mime.includes("mp4") || mime.includes("m4a") || mime.includes("aac")) return "m4a";
  if (mime.includes("webm")) return "webm";
  if (mime.includes("wav")) return "wav";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  if (mime.includes("ogg") || mime.includes("opus")) return "ogg";
  return "bin";
}

/** The phone sends the name percent-encoded (headers are Latin-1); a name that does not decode is kept as sent. */
export function decodedFileName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function headerOf(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Returns undefined when the body exceeds the limit, so callers answer 413. */
export async function readRawBody(request: IncomingMessage, limitBytes: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    total += buffer.byteLength;
    if (total > limitBytes) {
      request.destroy();
      return undefined;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const body = await readRawBody(request, REMOTE_LIMITS.clientMessageBytes);
  if (!body || body.byteLength === 0) return undefined;
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    return undefined;
  }
}
