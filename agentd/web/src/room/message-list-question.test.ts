/**
 * The open Vault approval card a room draws: no "Always allow" (docs/remote-pwa-plan.md decision 15) and the line that says
 * it is chosen on the Mac, in a Pickle's room and in the Picky room. Rendered the way `markdown/markdown.test.tsx` does it:
 * the components are called and the tree they return is searched, here for the `QuestionBubble` and its `request`.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { ComponentChildren, FunctionComponent, VNode } from "preact";

import type { PickyExtensionUiRequest, PickySessionMessage } from "../../../src/protocol";
import type { RemoteMainState } from "../../../src/remote/protocol";
import { delegationQuestion } from "../../../src/domain/pickle-delegation-question";
import { QuestionBubble } from "./bubbles/QuestionBubble";
import type { RoomActions } from "./contract";
import { MainBlock } from "./MainTaskBlocks";
import { setLocale } from "./i18n";
import { MessageList, MessageRow } from "./MessageList";

const NOTE_KEY = "remote.room.vault.alwaysOnMac";

/** Calls a component the way Preact would: a memoized one needs a `this` to set its update check on. */
function call(component: FunctionComponent<object>, props: object): ComponentChildren {
  return component.call({}, props) as ComponentChildren;
}

/**
 * The props of the first `QuestionBubble` in the tree. Components on the way are called and their output searched; the ones
 * between a room and its question (`MessageList`, `MainRows`, `MessageRow`) use no hooks, so they can be called outside a render.
 */
function questionIn(node: ComponentChildren): { request: PickyExtensionUiRequest } | undefined {
  if (node === null || node === undefined || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = questionIn(child);
      if (found) return found;
    }
    return undefined;
  }
  const vnode = node as VNode<{ children?: ComponentChildren }>;
  if (vnode.type === QuestionBubble) return vnode.props as unknown as { request: PickyExtensionUiRequest };
  if (typeof vnode.type === "function") return questionIn(call(vnode.type as FunctionComponent<object>, vnode.props));
  return questionIn(vnode.props?.children);
}

const approval: PickyExtensionUiRequest = {
  id: "ask-1",
  sessionId: "pickle-1",
  method: "askUserQuestion",
  title: 'Let the Pickle "release" use "GitHub"?',
  description: "GET api.github.com/user",
  createdAt: "2026-12-12T01:00:00.000Z",
  presentation: {
    code: "vaultUseApproval",
    params: { item: "GitHub", requesterKind: "pickle", requesterLabel: "release", target: "GET api.github.com/user", scopes: ["once", "session", "always"] },
  },
  questions: [{
    id: "scope",
    type: "radio",
    prompt: 'Let the Pickle "release" use "GitHub"?',
    required: true,
    options: [{ value: "once", label: "Allow once" }, { value: "session", label: "Keep allowing" }, { value: "always", label: "Always allow" }],
  }],
};

const actions = { openExternal: () => {}, openFile: () => {}, fileUrl: (path: string) => path } as unknown as RoomActions;
const send = async () => true;

function expectMacOnlyChoiceRemoved(request: PickyExtensionUiRequest | undefined, note: string): void {
  expect(request?.questions?.[0]?.options?.map((option) => option.value)).not.toContain("always");
  expect(request?.questions?.[0]?.options?.map((option) => option.value)).toContain("once");
  expect(request?.description).toContain(note);
}

describe("an open Vault approval in a room", () => {
  let note: string;

  beforeAll(() => {
    const remote = JSON.parse(readFileSync(new URL("../../i18n/remote-strings.json", import.meta.url), "utf8")) as Record<string, { ko: string; en: string }>;
    (globalThis as { __STRINGS__?: unknown }).__STRINGS__ = { ko: { [NOTE_KEY]: remote[NOTE_KEY]!.ko }, en: { [NOTE_KEY]: remote[NOTE_KEY]!.en } };
    setLocale("ko");
    note = remote[NOTE_KEY]!.ko;
  });

  it("leaves out Always allow and says it is chosen on the Mac, in a Pickle's room", () => {
    const message: PickySessionMessage = { id: "m1", kind: "system", createdAt: approval.createdAt, question: approval } as PickySessionMessage;
    const env = { sessionId: "pickle-1", actions, send, openReport: () => {} };
    const row = call(MessageRow as FunctionComponent<object>, { message, kind: "question", time: null, pendingRequest: approval, env });
    expectMacOnlyChoiceRemoved(questionIn(row)?.request, note);
  });

  it("leaves out Always allow and says it is chosen on the Mac, in the Picky room", () => {
    const main: RemoteMainState = { messages: [], busy: false, tasks: [], decisions: [], pendingQuestion: { ...approval, sessionId: "picky-main" } };
    const props = { sessionId: "main", main, actions, send, onEdit: () => {}, onRestore: () => {}, now: Date.parse(approval.createdAt) };
    const list = call(MessageList as FunctionComponent<object>, props);
    expectMacOnlyChoiceRemoved(questionIn(list)?.request, note);
  });
});

/** The decision cards and question forms a room draws, in order. Neither is called: the card's component uses hooks. */
function questionRows(node: ComponentChildren, out: VNode<Record<string, unknown>>[] = []): VNode<Record<string, unknown>>[] {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) questionRows(child, out);
    return out;
  }
  const vnode = node as VNode<Record<string, unknown> & { children?: ComponentChildren }>;
  if (vnode.type === MainBlock || vnode.type === QuestionBubble) out.push(vnode);
  // The activity line holds no question, and its lazy component uses hooks.
  else if (vnode.key === "main-activity") return out;
  else if (typeof vnode.type === "function") questionRows(call(vnode.type as FunctionComponent<object>, vnode.props), out);
  else questionRows(vnode.props?.children, out);
  return out;
}

function mainRows(main: RemoteMainState): VNode<Record<string, unknown>>[] {
  const props = { sessionId: "main", main, actions, send, onEdit: () => {}, onRestore: () => {}, now: Date.parse("2026-12-13T04:21:00.000Z") };
  return questionRows(call(MessageList as FunctionComponent<object>, props));
}

describe("the Picky room asking to hand work to a Pickle", () => {
  const decision: RemoteMainState["decisions"][number] = {
    id: "decision-7",
    state: "pending",
    title: "블로그 검색창 중복 버그 수정",
    question: "블로그 검색창 중복 버그 수정, 피클로 맡길까요?",
    instructions: "블로그 라우팅 시 검색창 중복 생성 버그 수정",
    createdAt: "2026-12-13T04:20:00.000Z",
    updatedAt: "2026-12-13T04:20:00.000Z",
  };
  // The form `pickle_delegation` action `ask` opens on the Mac for the same decision.
  const form: PickyExtensionUiRequest = {
    id: "ext-ui-1",
    sessionId: "picky-main",
    method: "askUserQuestion",
    createdAt: decision.createdAt,
    ...(delegationQuestion(decision.id, decision) as Pick<PickyExtensionUiRequest, "title" | "description" | "questions">),
  };

  it("shows the question once, as the decision card, not also as an input form", () => {
    const rows = mainRows({ messages: [], busy: true, tasks: [], decisions: [decision], pendingQuestion: form });
    expect(rows.filter((row) => row.type === MainBlock).map((row) => (row.props.block as { key: string }).key)).toEqual([`decision-${decision.id}`]);
    expect(rows.some((row) => row.type === QuestionBubble)).toBe(false);
  });

  // Answering the card settles the decision before the Mac closes its form: the form must not come back in between.
  it("does not bring the form back after the card was answered and before the form closes", () => {
    const answered = { ...decision, state: "task" as const, updatedAt: "2026-12-13T04:21:00.000Z" };
    const rows = mainRows({ messages: [], busy: true, tasks: [], decisions: [answered], pendingQuestion: form });
    expect(rows.some((row) => row.type === QuestionBubble)).toBe(false);
  });

  it("keeps the form when no card for its decision is on screen", () => {
    const rows = mainRows({ messages: [], busy: true, tasks: [], decisions: [], pendingQuestion: form });
    expect(rows.filter((row) => row.type === QuestionBubble)).toHaveLength(1);
  });
});
