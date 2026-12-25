/** What client-core knows of the windows of single Pickles: what each was opened for, reviews between two windows, and where a reviewed repository is. */
import { basename } from "node:path";
import { metaOf, type HeldSession } from "../fold/sessions";
import type { Topic } from "../page/protocol";
import type { DocumentWindow, WindowState, WindowTopic } from "../page/protocol-documents";
import type { ShellPort } from "../shell/port";
import type { ClientStores } from "../stores";
import { Reviews } from "./reviews";
import { DocumentWindows, windowTopic } from "./windows";

export interface DocumentSideOptions {
  supportDir: string;
  stores: Pick<ClientStores, "reviews" | "branchPins">;
  touch(topic: WindowTopic): void;
  session(sessionId: string): HeldSession | undefined;
  /** Whether a Pickle that `session` does not have is known to be gone, and not on its way. */
  isMissing(sessionId: string): boolean;
}

const TOPIC = /^window\/(?:review|report|toolHistory):(.+)$/;

export class DocumentSide {
  readonly windows: DocumentWindows;
  readonly reviews: Reviews;
  /** The repository each folder is in, as the Host last answered. A page may name a file of it and no repository of its own choice. */
  private readonly roots = new Map<string, string>();

  constructor(private readonly options: DocumentSideOptions) {
    this.windows = new DocumentWindows(options.touch);
    this.reviews = new Reviews(options.stores.reviews, options.stores.branchPins);
  }

  get supportDir(): string {
    return this.options.supportDir;
  }

  read(topic: Topic): WindowState | undefined {
    const sessionId = TOPIC.exec(topic)?.[1];
    if (sessionId === undefined) return undefined;
    const requests = this.windows.of(topic as WindowTopic);
    const session = this.options.session(sessionId);
    const meta = session && metaOf(session);
    if (!meta) return { availability: !session && (this.reviews.isDeleted(sessionId) || this.options.isMissing(sessionId)) ? "missing" : "loading", pickle: null, requests };
    const { title, titleOrigin, status, cwd } = meta;
    return { availability: "ready", pickle: { title, status, ...(titleOrigin ? { titleOrigin } : {}), ...(cwd === undefined ? {} : { cwd }) }, requests };
  }

  /** Nothing opens for a Pickle that is not there (`openReview` of PickyReviewOpening.swift). */
  async open(window: DocumentWindow, shell: ShellPort): Promise<void> {
    if (!this.options.session(window.sessionId)) return;
    const takeBack = this.windows.open(window);
    try {
      await shell.openWindow(window);
    } catch (error) {
      takeBack();
      throw error;
    }
  }

  sessionChanged(sessionId: string): void {
    for (const kind of ["review", "report", "toolHistory"] as const) this.options.touch(windowTopic(kind, sessionId));
  }

  /** The Pickle was deleted. */
  forget(sessionId: string): void {
    this.reviews.forget(sessionId);
  }

  prune(): void {
    this.reviews.prune((sessionId) => this.options.session(sessionId) !== undefined);
  }

  probed(cwd: string, document: unknown): void {
    const { root } = document as { root?: unknown };
    if (typeof root === "string") this.roots.set(cwd, root);
  }

  rootOf(cwd: string): string | undefined {
    return this.roots.get(cwd);
  }

  folderOf(sessionId: string): string | undefined {
    const session = this.options.session(sessionId);
    return session && metaOf(session)?.cwd;
  }

  /** For the log: the last part only. */
  folderName(sessionId: string): string {
    return basename((this.folderOf(sessionId) ?? "").replaceAll("\\", "/"));
  }
}
