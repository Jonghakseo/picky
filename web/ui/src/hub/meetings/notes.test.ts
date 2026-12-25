/** Documents, materials, action items and what follows an edit (`PickyHubMeetingNotesFollowUpTests`, `PickyMeetingMaterialsPresentationTests`). */
import { beforeAll, describe, expect, it } from "vitest";
import { mergeMemo } from "@src/domain/meeting-memo";
import { setLocale } from "../../i18n";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { actionReason, canHandOff, canRemoveAction, confirmTitle, existingFolders, folderNames, folderSections, initialFolder, initiallyChecked, ownerTag, reordered, trailingOf } from "./model/actions";
import { documentsPreview, documentsStartOpen, memoChange, previewLine } from "./model/documents";
import { changesVoice, documentSaved, foldChosen, isRewriting, materialsChanged, meetingSelected, namingFailed, NO_FOLLOW_UP, offeredDocument, settled, summarizedAgain, transcriptLeft, voiceNamed } from "./model/follow-up";
import { canReadAgain, canRemove, hasUserText, isTooLong, materialFailure, materialMeta, sourceOf, symbolOf, unreadCount } from "./model/materials";
import { timeOfDay } from "./model/format";
import { action, at, detail, iso, material, meeting, NOW } from "./testing";
import type { MeetingMaterial, MeetingNotes, MeetingStatus } from "./types";

beforeAll(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});

describe("context and memo", () => {
  // parity: P11-084
  it("start folded only on a finished meeting", () => {
    const statuses: MeetingStatus[] = ["planned", "recording", "paused", "transcribing", "waitingApp", "summarizing", "failed", "ready"];
    expect(statuses.filter((status) => !documentsStartOpen(meeting("a", { status })))).toEqual(["ready"]);
  });

  // parity: P11-086
  it("preview the first readable line of each and count the materials", () => {
    const [context, memo] = ["## People\n\n- Maya: PM\n- **Altos**", "\n- [ ] 04:12 check the **VAT** line\n- later"];
    expect(documentsPreview({ context, memo, materials: [material(), material()] })).toBe("Maya: PM \u00b7 04:12 check the VAT line \u00b7 2 materials");
    expect(documentsPreview({ memo, materials: [material()] })).toBe("04:12 check the VAT line \u00b7 1 material");
    expect(documentsPreview({ context: "## Only a heading\n", memo: "  \n", materials: [] })).toBeUndefined();
    expect(previewLine("**\n* x")).toBe("x");
  });

  // parity: P11-093, P11-094
  it("tell lines the card added from any other change, as the Host decides on saving", () => {
    const base = "- 00:04 sync";
    const cases: [string, string, ReturnType<typeof memoChange>][] = [
      [base, base, { kind: "none" }],
      [base, `${base}\n- 17:03 card\n- 18:00 leave`, { kind: "appended", added: 2 }],
      ["", "- 17:03 card", { kind: "appended", added: 1 }],
      ["a\r\nb", "a\nb\nc", { kind: "appended", added: 1 }],
      [base, `${base}!`, { kind: "conflict" }],
      [base, "- sync", { kind: "conflict" }],
      [base, "", { kind: "conflict" }],
    ];
    for (const [before, now, expected] of cases) {
      expect(memoChange(before, now)).toEqual(expected);
      const merged = mergeMemo(now, before, "mine");
      // The page offers Save exactly when the Host would take it, and says lines are kept exactly when it keeps them.
      expect("conflict" in merged).toBe(expected.kind === "conflict");
      if ("memo" in merged) expect(merged.memo.split("\n").length - 1).toBe(expected.kind === "appended" ? expected.added : 0);
    }
  });
});

describe("the offer to write the notes again", () => {
  const notes = (runId = "run-1", later = 0): MeetingNotes => ({ summary: "s", decisions: [], runId, createdAt: iso(NOW + later) });
  const ready = meeting("a", { visibleRunId: "run-1" });
  const saved = documentSaved(NO_FOLLOW_UP, "context", ready, notes());

  // parity: P11-096
  it("follows a saved document and ends with the notes it was about", () => {
    expect(offeredDocument(documentSaved(saved, "memo", ready, notes()), ready, notes())).toBe("memo");
    expect([offeredDocument(saved, ready, notes("run-1", 60_000)), offeredDocument(saved, ready, notes("run-2")), offeredDocument(saved, { ...ready, status: "summarizing" }, notes())]).toEqual([undefined, undefined, undefined]);
    expect([summarizedAgain(saved, "a"), meetingSelected(saved)].map((state) => offeredDocument(state, ready, notes()))).toEqual([undefined, undefined]);
    expect(offeredDocument(documentSaved(NO_FOLLOW_UP, "memo", ready, undefined), ready, undefined)).toBeUndefined();
    expect(foldChosen(saved, "a", true).isOpen).toEqual({ a: true });
    expect(meetingSelected(foldChosen(saved, "a", true)).isOpen).toEqual({ a: true });
  });

  // parity: P11-107
  it("follows materials whose text changed, not a first load or another meeting", () => {
    const of = (id: string, materials: MeetingMaterial[]) => detail(meeting(id), { materials });
    const { text: _, textBy: __, readAt: ___, ...unread } = material();
    const reading: MeetingMaterial = { ...unread, state: "reading" };
    expect([materialsChanged(of("a", [reading]), of("a", [material()])), materialsChanged(of("a", [material()]), of("a", []))]).toEqual([true, true]);
    expect([materialsChanged(of("a", []), of("a", [reading])), materialsChanged(of("a", [reading]), of("a", [{ ...unread, state: "failed" }])), materialsChanged(of("a", []), of("b", [material()])), materialsChanged(undefined, of("a", [material()]))]).toEqual([false, false, false, false]);
  });

  // parity: P11-127, P11-128
  it("waits for a speaker's name until the notes have it, or nothing comes", () => {
    const named = voiceNamed(NO_FOLLOW_UP, ready, "run-1", notes(), 1)!;
    expect([ready, { ...ready, status: "summarizing" as const }, { ...ready, status: "failed" as const }].map((one) => isRewriting(named, one, notes()))).toEqual([true, true, false]);
    expect(isRewriting(named, ready, notes("run-1", 90_000))).toBe(false);
    expect([voiceNamed(NO_FOLLOW_UP, ready, "run-2", notes(), 1), voiceNamed(NO_FOLLOW_UP, meeting("a", { status: "recording" }), "run-1", undefined, 1)]).toEqual([undefined, undefined]);
    expect(isRewriting(settled(named, { ...ready, status: "failed" }, notes()), ready, notes())).toBe(false);
    expect([namingFailed(named, "a", 1), namingFailed(voiceNamed(named, ready, "run-1", notes(), 2)!, "a", 1)].map((state) => isRewriting(state, ready, notes()))).toEqual([false, true]);
    expect((["summarizing", "ready", undefined] as const).map((status) => isRewriting(transcriptLeft(named, "a", status), ready, notes()))).toEqual([true, false, false]);
    expect([changesVoice(undefined, "Maya", false), changesVoice({ voice: 1, name: "Maya" }, " Maya ", false), changesVoice({ voice: 1, name: "Maya" }, undefined, true), changesVoice({ voice: 1, me: true }, undefined, true), changesVoice({ voice: 1, me: true }, "Maya", false), changesVoice({ voice: 1, name: "Maya" }, undefined, false), changesVoice(undefined, undefined, false)])
      .toEqual([true, false, true, false, true, true, false]);
  });
});

describe("materials", () => {
  // parity: P11-100
  it("are named by their link's host", () => {
    const names = ["https://www.notion.so/a", "https://orbit.slack.com/a", "https://github.com/a/b/pull/1", "https://a.atlassian.net/browse/P-1", "https://a.atlassian.net/wiki/spaces/P", "https://docs.google.com/d", "https://www.example.co.kr/a", "https://notnotion.so/a", "https://team.notion.site/a", "https://linear.app/a", "https://drive.google.com/a", "https://www.figma.com/a"].map((url) => Object.values(sourceOf(material({ url }))!));
    expect(names).toEqual([
      ["Notion", "doc.text"], ["Slack", "bubble.left.and.bubble.right"], ["GitHub", "chevron.left.forwardslash.chevron.right"], ["Jira", "checklist"], ["Confluence", "doc.text"], ["Google Docs", "doc.text"], ["example.co.kr", "globe"], ["notnotion.so", "globe"],
      ["Notion", "doc.text"], ["Linear", "checklist"], ["Google Drive", "folder"], ["Figma", "square.on.circle"],
    ]);
    const { url: _, ...text } = material({ origin: "added", textBy: "user" });
    expect([symbolOf(material({ url: "https://www.notion.so/a", state: "reading" })), symbolOf(material({ url: "https://www.notion.so/a" })), symbolOf(text), sourceOf(text)]).toEqual(["link", "doc.text", "text.alignleft", undefined]);
  });

  // parity: P11-099
  it("say where they are from and when they were read", () => {
    const time = timeOfDay(at(0, 10, 42));
    const notion = material({ url: "https://www.notion.so/a" });
    expect([materialMeta(notion, NOW), materialMeta(notion, at(2, 9)), materialMeta({ ...notion, textBy: "user" }, NOW), materialMeta({ ...notion, state: "reading", origin: "context" }, NOW)])
      .toEqual([`Notion \u00b7 Link in Memo \u00b7 Read ${time}`, `Notion \u00b7 Link in Memo \u00b7 Read Nov 4 ${time}`, `Notion \u00b7 Your text \u00b7 Added ${time}`, "Notion \u00b7 Link in Context"]);
  });

  // parity: P11-104
  it("offer what their origin and author allow", () => {
    expect((["memo", "context", "added", "briefing"] as const).map((origin) => canRemove(material({ origin })))).toEqual([false, false, true, true]);
    expect([canReadAgain(material()), canReadAgain(material({ state: "failed" })), canReadAgain(material({ state: "reading" })), canReadAgain(material({ textBy: "user" }))]).toEqual([true, true, false, false]);
    expect([hasUserText(material({ textBy: "user" })), hasUserText(material())]).toEqual([true, false]);
    // parity: P11-101
    expect((["noTool", "noAccess", "notFound", "timedOut", "failed"] as const).map((failure) => materialFailure(material({ failure })))).toEqual([
      "Couldn't read it. No connected tool opens this kind of link.", "Couldn't read it. It needs a sign-in or a permission.", "Couldn't read it. Nothing is at this link.", "Couldn't read it. It took too long.", "Couldn't read it.",
    ]);
  });

  // parity: P11-087, P11-105
  it("count what could not be read, and take up to 8,000 characters", () => {
    expect(unreadCount([material(), material({ state: "failed" }), material({ state: "reading" })])).toBe(1);
    expect([isTooLong(`${"\uac00".repeat(8_000)}  \n`), isTooLong("\uac00".repeat(8_001))]).toEqual([false, true]);
  });
});

describe("action items", () => {
  // parity: P11-074, P23-274
  it("show one thing at their end, by state", () => {
    const deleted = action(1, { reason: "The Pickle was deleted." });
    expect([action(1), action(1, { owner: "me" }), action(1, { owner: "other", ownerName: "Maya" }), action(1, { owner: "other" }), deleted].map((one) => trailingOf(one))).toEqual([undefined, { kind: "tag", text: "Me", isOwner: true }, { kind: "tag", text: "Maya", isOwner: true }, { kind: "tag", text: "Someone else", isOwner: true }, undefined]);
    expect([action(1, { status: "handing" }), action(1, { status: "running", pickleSessionId: "s" }), action(1, { status: "done", pickleSessionId: "s" }), action(1, { status: "done" }), action(1, { reason: "x" })].map((one) => trailingOf(one)))
      .toEqual([{ kind: "tag", text: "Starting Pickle" }, { kind: "pickle", text: "In Progress", isFinished: false }, { kind: "pickle", text: "Done", isFinished: true }, { kind: "tag", text: "Done" }, { kind: "retry" }]);
    expect(ownerTag(action(1, { owner: "other", ownerName: "x".repeat(21) }))).toBe(`${"x".repeat(19)}\u2026`);
    expect([actionReason(deleted), actionReason(action(1, { reason: "Working folder does not exist: /Users/me/work/billing" })), actionReason(action(1, { reason: "spawn EACCES" })), actionReason(action(1))]).toEqual([
      { text: "The Pickle was deleted", tone: "tertiary" }, { text: "Folder not found \u00b7 ~/work/billing", tone: "warning" }, { text: "Couldn't start the Pickle", tone: "warning", detail: "spawn EACCES" }, undefined,
    ]);
    expect([action(1), action(1, { status: "handing" }), action(1, { status: "running" }), action(1, { status: "done" })].map(canRemoveAction)).toEqual([true, false, false, true]);
  });

  // parity: P11-073, P11-075
  it("start checked unless they are someone else's, or only the one asked for", () => {
    const actions = [action(1, { owner: "me" }), action(2, { owner: "other" }), action(3), action(4, { status: "running" }), action(5, { reason: "x" })];
    expect([initiallyChecked(actions), initiallyChecked(actions, 2), initiallyChecked(actions, 4), actions.filter(canHandOff).length]).toEqual([[1, 3, 5], [2], [], 4]);
    expect([confirmTitle(0), confirmTitle(3)]).toEqual(["Choose What to Hand Off", "Hand 3 to One Pickle"]);
  });

  // parity: P11-076
  it("list each folder of the dock once", () => {
    const many = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    expect(folderSections({ pinned: ["a"], frequent: many, recent: many })).toEqual({ pinned: ["a"], frequent: ["b", "c", "d"], recent: ["e", "f", "g"] });
    expect(folderSections({ pinned: [], frequent: [], recent: many }).recent).toHaveLength(5);
    expect([initialFolder({ pinned: ["p"], frequent: ["f"], recent: ["r"] }), initialFolder({ pinned: [], frequent: ["f"], recent: ["r"] }), initialFolder(undefined)]).toEqual(["p", "r", undefined]);
    // Folders that are gone leave their places to others.
    const left = existingFolders({ pinned: ["p", "a"], frequent: many, recent: many }, { p: false, a: true, c: false, e: false, f: true });
    expect([folderSections(left), initialFolder(left), initialFolder(existingFolders({ pinned: ["p"], frequent: ["f"], recent: ["r"] }, { p: false, r: false })), initialFolder({ pinned: ["unknown", "a"], frequent: [], recent: [] }, { a: true })]).toEqual([{ pinned: ["a"], frequent: ["b", "d", "f"], recent: ["g", "h", "i"] }, "a", undefined, "a"]);
    expect([reordered(["a", "b", "c"], "a", "c"), reordered(["a", "b", "c"], "c", "a"), reordered(["a"], "a", "z")]).toEqual([["b", "c", "a"], ["c", "a", "b"], ["a"]]);
    expect([folderNames("/Users/me/work/shop"), folderNames("C:\\Users\\me\\shop\\")]).toEqual([{ name: "shop", parent: "~/work" }, { name: "shop", parent: "~" }]);
  });
});
