import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { CommandName, CommandOutcome, CoreToPage, Topic } from "../page/protocol";
import { MAX_PAGE_MESSAGE_BYTES } from "./budget";
import type { TopicHub, TopicMessage, TopicSink } from "./topic-hub";

/** What a page's transport has to offer. A WebSocket, a `MessagePort`, or two functions in a test. */
export interface PageTransport {
  send(text: string): void;
  /** Bytes handed over and not sent yet; 0 for a transport that cannot tell. */
  bufferedBytes(): number;
}

export type RunCommand = (name: CommandName, args: unknown, signal: AbortSignal) => Promise<CommandOutcome>;

/** The topics with a fixed name. A package that adds topics adds a line of its own, so that two of them merge without a conflict. */
const FIXED_TOPICS: ReadonlySet<string> = new Set([
  "connection", "dock", "main", "ui", "settings", "alarms", "github", "inbox", "vault", "presentation", "voice",
  "hubActivity", "vaultItems", "vaultImport",
  "meetings", "mailbox", "cronJobs", "handedPickles",
  "plugins", "connectors", "mcp", "githubConnector", "memory", "remote", "remoteActivity",
  "meetingLive", "meetingDesk", "meetingPlayback",
  "accounts", "permissions", "onboarding",
  "shellCommand",
  "cards",
]);
const TopicSchema = z.custom<Topic>((value) => typeof value === "string" && (FIXED_TOPICS.has(value) || /^(session|draft|meeting)\/[^/\s]{1,200}$/.test(value) || /^(display|overlay)\/.{1,500}$/.test(value) || /^window\/(review|report|toolHistory):[^/\s]{1,200}$/.test(value)), "unknown topic");
const PageMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("subscribe"), topic: TopicSchema }),
  z.object({ type: z.literal("unsubscribe"), topic: TopicSchema }),
  z.object({ type: z.literal("command"), id: z.string().min(1).max(100), name: z.string(), args: z.unknown() }),
  z.object({ type: z.literal("cancel"), id: z.string() }),
]);

/** Above this a page is not keeping up: its topics wait, and it gets their newest state in one snapshot when it has caught up. */
const MAX_UNSENT_BYTES = 4 * MAX_PAGE_MESSAGE_BYTES;
const DRAIN_CHECK_MS = 50;
/** Between two looks at whether a large result may go on. */
const RESULT_DRAIN_CHECK_MS = 5;
/** A UTF-16 unit is at most 3 bytes in UTF-8, and at most 6 as an escape inside a JSON string (`\u0000`). */
const PART_CHARS = Math.floor((MAX_PAGE_MESSAGE_BYTES - 200) / 6);

/** One page: its subscriptions, its running commands, and the size of what it is sent. */
export class PageConnection {
  private readonly topics = new Set<Topic>();
  private readonly running = new Map<string, AbortController>();
  /** Topics with changes this page was not sent. */
  private readonly behind = new Set<Topic>();
  private drainTimer?: NodeJS.Timeout;
  private nextPart = 0;
  private open = true;

  constructor(private readonly hub: TopicHub, private readonly run: RunCommand, private readonly transport: PageTransport) {}

  receive(text: string): void {
    if (!this.open) return;
    const parsed = PageMessageSchema.safeParse(parseJson(text));
    if (!parsed.success) return this.post({ type: "invalid", message: parsed.error.issues[0]?.message ?? "unreadable message" });
    const message = parsed.data;
    switch (message.type) {
      case "subscribe": return this.subscribe(message.topic);
      case "unsubscribe":
        this.topics.delete(message.topic);
        this.behind.delete(message.topic);
        return this.hub.unsubscribe(message.topic, this.sink);
      case "command": return void this.runCommand(message.id, message.name as CommandName, message.args);
      case "cancel": return this.running.get(message.id)?.abort();
    }
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    clearTimeout(this.drainTimer);
    for (const topic of this.topics) this.hub.unsubscribe(topic, this.sink);
    for (const controller of this.running.values()) controller.abort();
  }

  private subscribe(topic: Topic): void {
    // Asking again is how a page that lost track gets a new snapshot.
    this.behind.delete(topic);
    this.topics.add(topic);
    this.hub.subscribe(topic, this.sink);
  }

  private readonly sink: TopicSink = (message: TopicMessage): void => {
    if (this.behind.has(message.topic)) return;
    if (this.transport.bufferedBytes() <= MAX_UNSENT_BYTES) return this.post(message);
    this.behind.add(message.topic);
    this.drainTimer ??= setTimeout(() => this.catchUp(), DRAIN_CHECK_MS);
  };

  private catchUp(): void {
    this.drainTimer = undefined;
    if (this.transport.bufferedBytes() > 0) {
      this.drainTimer = setTimeout(() => this.catchUp(), DRAIN_CHECK_MS);
      return;
    }
    for (const topic of [...this.behind]) this.subscribe(topic);
  }

  private async runCommand(id: string, name: CommandName, args: unknown): Promise<void> {
    if (this.running.has(id)) return this.post({ type: "invalid", message: `command ${id} is already running` });
    const controller = new AbortController();
    this.running.set(id, controller);
    const outcome = await this.run(name, args, controller.signal);
    // The page sees what its command changed before it hears that it is done.
    if (this.open) this.hub.flush();
    await this.postResult({ type: "result", id, outcome }, controller.signal);
    this.running.delete(id);
  }

  /**
   * A large result (the diff of a review is up to 64 MiB) goes out part by part as the page takes it, so topics and other results
   * pass between the parts, and it stops when the page cancels.
   */
  private async postResult(message: Extract<CoreToPage, { type: "result" }>, signal: AbortSignal): Promise<void> {
    if (!this.open) return;
    const text = JSON.stringify(message);
    if (Buffer.byteLength(text, "utf8") <= MAX_PAGE_MESSAGE_BYTES) return this.transport.send(text);
    const id = (this.nextPart += 1);
    for (let start = 0; start < text.length; start += PART_CHARS) {
      if (signal.aborted) {
        this.postPart({ type: "part", id, text: "", final: true });
        return this.post({ ...message, outcome: { ok: false, error: { code: "cancelled", message: "The question was cancelled.", uncertain: false } } });
      }
      this.postPart({ type: "part", id, text: text.slice(start, start + PART_CHARS), final: start + PART_CHARS >= text.length });
      await nextTurn();
      while (this.open && !signal.aborted && (this.behind.size > 0 || this.transport.bufferedBytes() > MAX_PAGE_MESSAGE_BYTES)) await delay(RESULT_DRAIN_CHECK_MS);
      if (!this.open) return;
    }
  }

  private postPart(part: Extract<CoreToPage, { type: "part" }>): void {
    this.transport.send(JSON.stringify(part));
  }

  private post(message: CoreToPage): void {
    const text = JSON.stringify(message);
    if (Buffer.byteLength(text, "utf8") <= MAX_PAGE_MESSAGE_BYTES) return this.transport.send(text);
    const id = (this.nextPart += 1);
    for (let start = 0; start < text.length; start += PART_CHARS) {
      this.postPart({ type: "part", id, text: text.slice(start, start + PART_CHARS), final: start + PART_CHARS >= text.length });
    }
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
