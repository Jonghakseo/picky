/**
 * A shell on the other end of two pipes: one JSON object per line, in the words of `main.ts`. A call that wants an answer carries an
 * `id`; an answer that never comes is a refusal, except for a file or folder dialog, which waits for the user.
 */
import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import { PAGE_ADDRESS } from "../bridge/page-server";
import type { PermissionId } from "../page/protocol-accounts";
import type { HostServiceState, CompletionNotice, ShellWindow } from "../page/protocol";
import type { FolderUse, ShellNotice, ShellPort, ShellVault } from "./port";

const ANSWER_TIMEOUT_MS = 10_000;
/** A clipboard can hold a lot; nothing else is long. */
const MAX_LINE_CHARS = 16 * 1024 * 1024;

type ShellCall = Exclude<keyof ShellPort, "beep">;

export type ToShell =
  | { type: "ready"; protocol: 1; url: string; link: string }
  | { type: "host"; state: HostServiceState }
  | { type: "call"; id?: number; method: ShellCall; args: unknown }
  /** `ShellPort.beep`. Nothing answers it, and a shell that does not know it stays quiet. */
  | { type: "beep" }
  | { type: "link"; id: string | number; link: string }
  | { type: "unacknowledged"; notice: CompletionNotice }
  | { type: "stopped" };

const Id = z.union([z.string(), z.number()]);
const PermissionsSchema = z.array(z.object({ id: z.enum(["microphone", "accessibility", "screenRecording", "browserContent"]), isGranted: z.boolean() }));
export const FromShellSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("answer"), id: z.number(), value: z.unknown().optional(), error: z.string().optional() }),
  z.object({ type: z.literal("presenter"), attached: z.boolean() }),
  z.object({ type: z.literal("visibleCards"), cards: z.array(z.object({ sessionId: z.string(), display: z.string() })) }),
  z.object({ type: z.literal("dockShown"), isShown: z.boolean() }),
  z.object({ type: z.literal("notice"), id: z.string(), event: z.enum(["shown", "clicked", "dismissed"]) }),
  z.object({ type: z.literal("issueLink"), id: Id, page: z.string().regex(PAGE_ADDRESS).optional() }),
  z.object({ type: z.literal("retryHost") }),
  z.object({ type: z.literal("stopOtherHost") }),
  z.object({ type: z.literal("shutdown") }),
]);
export type FromShell = Exclude<z.infer<typeof FromShellSchema>, { type: "answer" }>;

export interface StdioHandlers {
  onMessage(message: FromShell): void;
  /** The shell is gone. */
  onEnd(): void;
  onUnreadable(reason: string): void;
}

export class StdioShell implements ShellPort, ShellVault {
  private readonly waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private nextId = 0;
  private buffer = "";
  private ended = false;

  constructor(private readonly input: Readable, private readonly output: Writable, private readonly handlers: StdioHandlers, private readonly answerTimeoutMs = ANSWER_TIMEOUT_MS) {}

  /** Not in the constructor: a message must find its reader ready. */
  listen(): void {
    this.input.setEncoding("utf8");
    this.input.on("data", (chunk: string) => this.read(chunk));
    for (const event of ["end", "close", "error"] as const) this.input.on(event, () => this.end());
    // The shell went away while something was written to it.
    this.output.on("error", () => this.end());
  }

  send(message: ToShell): void {
    if (!this.ended) this.output.write(`${JSON.stringify(message)}\n`);
  }

  openWindow = async (window: ShellWindow): Promise<void> => { await this.call("openWindow", window); };
  openUrl = async (url: string): Promise<void> => { await this.call("openUrl", { url }); };
  openFile = async (path: string): Promise<void> => { await this.call("openFile", { path }); };
  revealFile = async (path: string): Promise<void> => { await this.call("revealFile", { path }); };
  writeClipboardText = async (text: string): Promise<void> => { await this.call("writeClipboardText", { text }); };
  readClipboardText = async (): Promise<string> => z.string().parse(await this.call("readClipboardText", {}));
  chooseFolder = async (options: { startIn?: string; use?: FolderUse }): Promise<string | null> => z.string().nullable().parse(await this.call("chooseFolder", options, null) ?? null);
  chooseFile = async (options: { extensions: string[]; startIn?: string }): Promise<string | null> => z.string().nullable().parse(await this.call("chooseFile", options, null) ?? null);
  chooseFiles = async (options: { extensions: string[]; use: "meetingImport" }): Promise<string[]> => z.array(z.string()).parse(await this.call("chooseFiles", options, null) ?? []);
  verifyUser = async (request: { purpose: "show" | "copy"; itemName: string }): Promise<boolean> => await this.call("verifyUser", request, null) === true;
  copySecret = async (text: string): Promise<void> => { await this.call("copySecret", { text }); };

  permissions = async (): ReturnType<ShellPort["permissions"]> => PermissionsSchema.parse(await this.call("permissions", {}));
  requestPermission = async (id: PermissionId): Promise<void> => { await this.call("requestPermission", { id }); };

  showNotice(notice: ShellNotice): void {
    this.send({ type: "call", method: "showNotice", args: notice });
  }

  withdrawNotice(noticeId: string): void {
    this.send({ type: "call", method: "withdrawNotice", args: { id: noticeId } });
  }

  requestAttention(isWanted: boolean): void {
    this.send({ type: "call", method: "requestAttention", args: { isWanted } });
  }

  beep(): void {
    this.send({ type: "beep" });
  }

  playSound(sound: "alarm"): void {
    this.send({ type: "call", method: "playSound", args: { sound } });
  }

  private call(method: ShellCall | keyof ShellVault, args: unknown, timeoutMs: number | null = this.answerTimeoutMs): Promise<unknown> {
    if (this.ended) return Promise.reject(new Error("The shell is gone."));
    const id = (this.nextId += 1);
    return new Promise<unknown>((resolve, reject) => {
      const timer = timeoutMs === null ? undefined : setTimeout(() => settle(() => reject(new Error(`The shell did not answer ${method}.`))), timeoutMs);
      const settle = (act: () => void): void => {
        clearTimeout(timer);
        this.waiting.delete(id);
        act();
      };
      this.waiting.set(id, { resolve: (value) => settle(() => resolve(value)), reject: (error) => settle(() => reject(error)) });
      // A shell answers a method it does not know with an error (`ShellVault`), so its own list need not name every one.
      this.send({ type: "call", id, method: method as ShellCall, args });
    });
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    for (let end = this.buffer.indexOf("\n"); end !== -1; end = this.buffer.indexOf("\n")) {
      const line = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end + 1);
      if (line !== "") this.receive(line);
    }
    if (this.buffer.length > MAX_LINE_CHARS) {
      this.buffer = "";
      this.handlers.onUnreadable("a line is too long");
    }
  }

  private receive(line: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return this.handlers.onUnreadable("a line is not JSON");
    }
    const parsed = FromShellSchema.safeParse(raw);
    if (!parsed.success) return this.handlers.onUnreadable(parsed.error.issues[0]?.message ?? "invalid");
    const message = parsed.data;
    if (message.type !== "answer") return this.handlers.onMessage(message);
    const call = this.waiting.get(message.id);
    if (message.error === undefined) call?.resolve(message.value);
    else call?.reject(new Error(message.error));
  }

  private end(): void {
    if (this.ended) return;
    this.ended = true;
    for (const call of [...this.waiting.values()]) call.reject(new Error("The shell is gone."));
    this.handlers.onEnd();
  }
}
