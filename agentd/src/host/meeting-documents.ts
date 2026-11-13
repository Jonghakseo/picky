import { randomUUID } from "node:crypto";
import type { MeetingDetail } from "../domain/meeting.js";
import { meetingAttendees, otherAttendees } from "../domain/meeting.js";
import {
  cutTitle,
  linkTitle,
  MEETING_MATERIAL_SUMMARY_MAX_CHARS,
  MEETING_MATERIAL_TEXT_MAX_CHARS,
  MEETING_MATERIALS_MAX,
  planLinkMaterials,
  promptMaterials,
  soleLink,
  textTitle,
  type MeetingBriefingSource,
  type MeetingMaterial,
  type MeetingMaterialFailure,
  type MeetingMaterialReader,
  type MeetingMaterialReadResult,
  type MeetingPromptMaterial,
} from "../domain/meeting-material.js";
import { appendMemoLine, meetingMemo, MEETING_MEMO_MAX_CHARS, memoLine, mergeMemo } from "../domain/meeting-memo.js";
import type { LogField } from "../local-log.js";
import { MeetingError } from "./meeting-error.js";
import { toMaterial } from "./meeting-mappers.js";
import type { MeetingCommand } from "./meeting-protocol.js";
import type { MeetingMaterialRecord, MeetingPatch, MeetingRecord, MeetingStore } from "./meeting-store.js";

/** Links read at once. The rest wait here, so the Host's wait for the primary starts when a link is really sent. */
const MAX_READS = 2;
/** After the Host starts, links left `reading` by the run before are read again once the primary has had time to connect. */
const RESUME_DELAY_MS = 30_000;

type Command<T extends MeetingCommand["type"]> = Extract<MeetingCommand, { type: T }>;

/** The meeting service's side of the documents: its line of changes and the writes the documents may not make themselves. */
export interface MeetingDocumentsPort {
  /** Runs work inside the service's one line of changes; whatever it changes is published after it. */
  line<T>(work: () => Promise<T> | T): Promise<T>;
  patch(record: MeetingRecord, patch: MeetingPatch): void;
  detail(record: MeetingRecord): MeetingDetail;
  /** What a planned meeting's briefing works from changed: a briefing written already read the old text (`MeetingPlanner.materialChanged`). */
  briefingMaterialChanged(record: MeetingRecord): void;
}

export interface MeetingDocumentsOptions {
  store: MeetingStore;
  port: MeetingDocumentsPort;
  /** Reads a link in the primary. Without one, a link material says it could not be read. */
  reader?: MeetingMaterialReader | undefined;
  now: () => number;
  idFactory?: (() => string) | undefined;
  resumeDelayMs?: number | undefined;
  log?: ((event: string, fields?: Record<string, LogField>) => void) | undefined;
}

/**
 * What the user gives a meeting to work from: its memo, its context, and its materials (자료, `domain/meeting-material.ts`). The
 * meeting service owns the line of changes; every method that takes a record is called inside it.
 *
 * A link written in the memo or the context becomes a material by itself and leaves with the link. Reading a link is the slow part:
 * the material is saved as `reading`, a Task in the primary opens it outside the line, and its answer comes back through the line
 * and is dropped when the material is gone or was written over meanwhile.
 */
export class MeetingDocuments {
  private readonly reads = new Map<string, AbortController>();
  private readonly waiting: string[] = [];
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(private readonly options: MeetingDocumentsOptions) {}

  private get store(): MeetingStore {
    return this.options.store;
  }

  // MARK: Lifecycle

  /** Links the run before left `reading` are read again, and upcoming meetings whose memo already holds links get their materials. */
  start(): void {
    this.stopped = false;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.options.port.line(() => {
        for (const record of this.store.meetingsWithStatus("planned")) this.syncLinks(record);
        for (const material of this.store.readingMaterials()) this.enqueue(material.id);
      }).catch((error: unknown) => this.log("meeting materials could not be resumed", { error: errorText(error) }));
    }, this.options.resumeDelayMs ?? RESUME_DELAY_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const controller of this.reads.values()) controller.abort();
    this.reads.clear();
    this.waiting.length = 0;
  }

  /** The meeting is deleted (its materials go with its row): nothing is read for it any more. */
  forget(meetingId: string): void {
    for (const material of this.store.materialsFor(meetingId)) this.cancelRead(material.id);
  }

  // MARK: Reading the documents

  materials(meetingId: string): MeetingMaterial[] {
    return this.store.materialsFor(meetingId).map(toMaterial);
  }

  /** The materials as a prompt reads them: for the notes only those with a text, for the briefing also the links not read yet. */
  promptMaterials(meetingId: string, options: { readOnly: boolean }): { materials?: MeetingPromptMaterial[] } {
    const materials = promptMaterials(this.store.materialsFor(meetingId)).filter((material) => !options.readOnly || material.text !== undefined);
    return materials.length > 0 ? { materials } : {};
  }

  // MARK: Memo and context

  /** Adds one line to the memo. `atMs` is the elapsed recording time while the meeting records (or is paused), unless the caller names one; after the meeting there is none. */
  addMemo(record: MeetingRecord, command: Command<"addMeetingMemo">): MeetingDetail {
    if (command.text.trim() === "") throw new MeetingError("meetingInvalid", "A memo needs some text.");
    const recording = (record.status === "recording" || record.status === "paused") && record.startedAt !== undefined;
    const atMs = command.atMs ?? (recording ? Math.max(0, this.options.now() - record.startedAt!) : undefined);
    return this.saveMemo(record, appendMemoLine(record.memo, memoLine(command.text, atMs)));
  }

  /** Replaces the memo. With a `base` (the memo the editor opened) lines added since stay; any other change since is a conflict. */
  setMemo(record: MeetingRecord, command: Command<"setMeetingMemo">): MeetingDetail {
    const merged = command.base === undefined ? { memo: command.text } : mergeMemo(record.memo, command.base, command.text);
    if ("conflict" in merged) throw new MeetingError("meetingMemoChanged", "The memo changed elsewhere while it was being edited. Load it again.");
    return this.saveMemo(record, merged.memo);
  }

  private saveMemo(record: MeetingRecord, text: string): MeetingDetail {
    const memo = meetingMemo(text);
    if (memo !== null && [...memo].length > MEETING_MEMO_MAX_CHARS) throw new MeetingError("meetingInvalid", `A meeting's memo keeps at most ${MEETING_MEMO_MAX_CHARS} characters.`);
    return this.saveDocument(record, memo !== (record.memo ?? null), { memo });
  }

  setContext(record: MeetingRecord, context: string | null): MeetingDetail {
    return this.saveDocument(record, context !== (record.context ?? null), { context });
  }

  /** Saves the memo or the context. A real change is told to a planned meeting's briefing, and the links written there become the materials. */
  private saveDocument(record: MeetingRecord, changed: boolean, patch: MeetingPatch): MeetingDetail {
    this.options.port.patch(record, patch);
    const saved = this.store.getMeeting(record.id)!;
    if (changed) {
      this.options.port.briefingMaterialChanged(saved);
      this.syncLinks(saved);
    }
    return this.options.port.detail(saved);
  }

  /** Makes the materials follow the links written in the memo and the context (`planLinkMaterials`). */
  private syncLinks(record: MeetingRecord): void {
    const existing = this.store.materialsFor(record.id);
    const plan = planLinkMaterials(existing, { memo: record.memo, context: record.context }, MEETING_MATERIALS_MAX - existing.length);
    if (plan.add.length === 0 && plan.remove.length === 0 && plan.retag.length === 0) return;
    const now = this.options.now();
    for (const id of plan.remove) this.deleteMaterial(id);
    for (const { id, origin } of plan.retag) {
      const material = this.store.getMaterial(id);
      if (material) this.store.saveMaterial({ ...material, origin, updatedAt: now });
    }
    for (const { url, origin } of plan.add) this.insertLink(record.id, url, origin, now);
    this.options.port.patch(record, {});
  }

  // MARK: Material commands

  addMaterial(record: MeetingRecord, command: Command<"addMeetingMaterial">): MeetingDetail {
    const content = command.content.trim();
    if (content === "") throw new MeetingError("meetingInvalid", "A material needs a link or some text.");
    const existing = this.store.materialsFor(record.id);
    const link = soleLink(content);
    // The same link again is the material that is already there.
    if (link !== undefined && existing.some((material) => material.url === link)) return this.options.port.detail(record);
    if (existing.length >= MEETING_MATERIALS_MAX) throw new MeetingError("meetingInvalid", `A meeting keeps at most ${MEETING_MATERIALS_MAX} materials. Remove one first.`);
    const now = this.options.now();
    if (link !== undefined) {
      this.insertLink(record.id, link, "added", now);
    } else {
      this.store.saveMaterial({
        id: this.newId(), meetingId: record.id, origin: "added", title: command.title ? cutTitle(command.title) : textTitle(content), state: "read",
        text: userText(content), textBy: "user", readAt: now, createdAt: now, updatedAt: now,
      });
      this.options.port.briefingMaterialChanged(record);
    }
    return this.changed(record);
  }

  removeMaterial(record: MeetingRecord, command: Command<"removeMeetingMaterial">): MeetingDetail {
    const material = this.require(record, command.materialId);
    if (material.origin === "memo" || material.origin === "context") {
      throw new MeetingError("meetingWrongState", `This material is a link in the meeting's ${material.origin}. Delete the link there and it leaves the materials.`);
    }
    this.deleteMaterial(material.id);
    this.options.port.briefingMaterialChanged(record);
    return this.changed(record);
  }

  rereadMaterial(record: MeetingRecord, command: Command<"rereadMeetingMaterial">): MeetingDetail {
    const material = this.require(record, command.materialId);
    if (material.url === undefined) throw new MeetingError("meetingWrongState", "This material is a text, not a link: there is nothing to read again.");
    if (material.textBy === "user") throw new MeetingError("meetingWrongState", "The user wrote this material's text. Edit the text, or remove the material and add the link again.");
    if (material.state !== "reading") {
      const { failure: _failure, ...rest } = material;
      this.store.saveMaterial({ ...rest, state: "reading", updatedAt: this.options.now() });
    }
    this.enqueue(material.id);
    return this.changed(record);
  }

  /** The user's own text for a material: an edit of a text they wrote, or the content of a link (which stops being read). */
  setMaterialText(record: MeetingRecord, command: Command<"setMeetingMaterialText">): MeetingDetail {
    const material = this.require(record, command.materialId);
    const text = command.text.trim();
    if (text === "") throw new MeetingError("meetingInvalid", "A material needs some text.");
    this.cancelRead(material.id);
    const now = this.options.now();
    const { failure: _failure, ...rest } = material;
    this.store.saveMaterial({
      ...rest, title: command.title ? cutTitle(command.title) : material.title, state: "read", text: userText(text), textBy: "user", readAt: now, updatedAt: now,
    });
    this.options.port.briefingMaterialChanged(record);
    return this.changed(record);
  }

  /**
   * Documents the briefing's Task opened by itself become materials, so the notes after the meeting read them too. A link that is a
   * material already is left alone, and the briefing is not told: it is the one that read them.
   */
  addFound(record: MeetingRecord, sources: readonly MeetingBriefingSource[]): void {
    const existing = this.store.materialsFor(record.id);
    const known = new Set(existing.flatMap((material) => (material.url !== undefined ? [material.url] : [])));
    let room = MEETING_MATERIALS_MAX - existing.length;
    const now = this.options.now();
    let added = 0;
    for (const source of sources) {
      const link = soleLink(source.url);
      if (link === undefined || known.has(link) || room <= 0) continue;
      known.add(link);
      room -= 1;
      added += 1;
      this.store.saveMaterial({
        id: this.newId(), meetingId: record.id, origin: "briefing", url: link, title: cutTitle(source.title), state: "read",
        text: cut(source.text, MEETING_MATERIAL_SUMMARY_MAX_CHARS), textBy: "picky", readAt: now, createdAt: now, updatedAt: now,
      });
    }
    if (added > 0) this.options.port.patch(record, {});
  }

  // MARK: Reading a link

  private insertLink(meetingId: string, url: string, origin: MeetingMaterialRecord["origin"], now: number): void {
    const id = this.newId();
    this.store.saveMaterial({ id, meetingId, origin, url, title: linkTitle(url), state: "reading", createdAt: now, updatedAt: now });
    this.enqueue(id);
  }

  private enqueue(materialId: string): void {
    if (this.stopped || this.reads.has(materialId) || this.waiting.includes(materialId)) return;
    this.waiting.push(materialId);
    this.pump();
  }

  private pump(): void {
    while (!this.stopped && this.reads.size < MAX_READS) {
      const materialId = this.waiting.shift();
      if (materialId === undefined) return;
      const controller = new AbortController();
      this.reads.set(materialId, controller);
      void this.read(materialId, controller)
        .catch((error: unknown) => this.log("meeting material read could not be applied", { materialId, error: errorText(error) }))
        .finally(() => {
          if (this.reads.get(materialId) === controller) this.reads.delete(materialId);
          this.pump();
        });
    }
  }

  /** Asks the primary outside the line, then writes the answer inside it if the material is still the one that was asked about. */
  private async read(materialId: string, controller: AbortController): Promise<void> {
    const request = await this.options.port.line(() => {
      const material = this.store.getMaterial(materialId);
      const record = material ? this.store.getMeeting(material.meetingId) : undefined;
      if (!material || !record || material.state !== "reading" || material.url === undefined) return undefined;
      const event = this.store.getEvent(record.id);
      return {
        meetingId: record.id,
        url: material.url,
        title: event?.title ?? record.title,
        attendees: otherAttendees(meetingAttendees(record.attendees, event)).map((attendee) => attendee.name),
      };
    });
    if (!request || controller.signal.aborted) return;
    const result = await this.ask(request, controller.signal);
    await this.options.port.line(() => {
      const material = this.store.getMaterial(materialId);
      const record = material ? this.store.getMeeting(material.meetingId) : undefined;
      // Removed, written over by the user, or read again for another link while the primary worked: the answer is dropped.
      if (this.stopped || controller.signal.aborted || !material || !record || material.state !== "reading" || material.url !== request.url) return;
      const now = this.options.now();
      const text = result.text?.trim() ?? "";
      if (result.failure === undefined && text !== "") {
        this.store.saveMaterial({
          ...material, title: result.title?.trim() ? cutTitle(result.title) : material.title, state: "read",
          text: cut(text, MEETING_MATERIAL_SUMMARY_MAX_CHARS), textBy: "picky", readAt: now, updatedAt: now,
        });
        this.options.port.briefingMaterialChanged(record);
      } else {
        const { text: _text, textBy: _textBy, readAt: _readAt, ...rest } = material;
        this.store.saveMaterial({ ...rest, state: "failed", failure: result.failure ?? "failed", updatedAt: now });
      }
      this.options.port.patch(record, {});
    });
  }

  private async ask(request: Parameters<MeetingMaterialReader["read"]>[0], signal: AbortSignal): Promise<MeetingMaterialReadResult> {
    if (!this.options.reader) return { failure: "failed" };
    try {
      return await this.options.reader.read(request, signal);
    } catch (error) {
      this.log("meeting material could not be read", { meetingId: request.meetingId, error: errorText(error) });
      return { failure: "failed" satisfies MeetingMaterialFailure };
    }
  }

  private cancelRead(materialId: string): void {
    this.reads.get(materialId)?.abort();
    this.reads.delete(materialId);
    const waiting = this.waiting.indexOf(materialId);
    if (waiting !== -1) this.waiting.splice(waiting, 1);
  }

  // MARK: Helpers

  private deleteMaterial(materialId: string): void {
    this.cancelRead(materialId);
    this.store.deleteMaterial(materialId);
  }

  private require(record: MeetingRecord, materialId: string): MeetingMaterialRecord {
    const material = this.store.getMaterial(materialId);
    if (!material || material.meetingId !== record.id) throw new MeetingError("meetingNotFound", `Material not found: ${materialId}`);
    return material;
  }

  /** Bumps the meeting so its clients read it again, and answers with it as it is now. */
  private changed(record: MeetingRecord): MeetingDetail {
    this.options.port.patch(record, {});
    return this.options.port.detail(this.store.getMeeting(record.id)!);
  }

  private newId(): string {
    return (this.options.idFactory ?? (() => `mat_${randomUUID().replace(/-/g, "").slice(0, 10)}`))();
  }

  private log(event: string, fields?: Record<string, LogField>): void {
    this.options.log?.(event, fields);
  }
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function cut(text: string, max: number): string {
  const characters = [...text.trim()];
  return characters.length <= max ? characters.join("") : `${characters.slice(0, max - 1).join("")}…`;
}

/** The user's text as stored: line breaks made plain, the ends trimmed, and no longer than a material keeps. */
function userText(text: string): string {
  return cut(text.replace(/\r\n?/g, "\n"), MEETING_MATERIAL_TEXT_MAX_CHARS);
}
