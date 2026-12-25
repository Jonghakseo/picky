/**
 * One Pickle's pull request as its card uses it: the `github` topic, the popover's last action, and the commands behind the buttons
 * (Picky/Sessions/PickyGithubPullRequestStore.swift). Nothing here is sent twice, and only the Host's answer ends an action.
 */
import { signal, type Signal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import type { CommandArgs, GithubSession, GithubState } from "../../../../client-core/src/page/protocol";
import type { PageSource } from "../../page/source";
import { memoryOf, type Memory } from "../memory";
import { primaryPullRequest, stillAsked, type ActionKind, type ActionState, type PopoverInputs, type Summary } from "./presentation";

type ActionArgs = Omit<CommandArgs<"github.action">, "sessionId" | "repo" | "number" | "kind">;
type ManageArgs = Pick<CommandArgs<"github.setAutoManage">, "on" | "styleId" | "note">;

export interface PullRequest {
  summary: Summary;
  session: GithubSession;
  inputs: Omit<PopoverInputs, "now" | "locale">;
  run(kind: ActionKind, args?: ActionArgs): void;
  handOff(choice?: { styleId?: string; instruction?: string }): void;
  manage(change: ManageArgs): void;
  later(): void;
  /** The user goes to GitHub to look: the news is over. */
  lookedOnGitHub(): void;
  opened(): void;
  closed(): void;
}

const isSame = (a: { repo: string; number: number } | undefined, b: { repo: string; number: number }): boolean => a?.repo === b.repo && a.number === b.number;

/** What the user did with a Pickle's pull request, for as long as the page lives (`PickyGithubSessionModel`): a card that closes forgets none of it. */
interface Kept {
  action: Signal<ActionState>;
  /** With "Later" and the reviewers asked again, until they answered or the request was withdrawn. */
  memory: Memory;
  handOffFailure: Signal<string | undefined>;
  manageFailure: Signal<string | undefined>;
}
const keptBySource = new WeakMap<PageSource, Map<string, Kept>>();

function keptOf(source: PageSource, sessionId: string): Kept {
  const all = keptBySource.get(source) ?? new Map<string, Kept>();
  keptBySource.set(source, all);
  const kept = all.get(sessionId) ?? { action: signal<ActionState>({ kind: "idle" }), memory: memoryOf(source, sessionId), handOffFailure: signal<string | undefined>(undefined), manageFailure: signal<string | undefined>(undefined) };
  all.set(sessionId, kept);
  return kept;
}

/** Takes out who answered, on every display and with no card open: the one that asked them may be gone. */
export function followRequests(source: PageSource): () => void {
  return source.subscribe("github", ({ sessions }) => {
    for (const [id, session] of Object.entries(sessions)) {
      const [summary, { askedAgain, keep }] = [primaryPullRequest(session), memoryOf(source, id)];
      const still = summary ? stillAsked(askedAgain.peek(), summary) : askedAgain.peek();
      if (still.size < askedAgain.peek().size) keep({ askedAgain: [...still] });
    }
  });
}

export function usePullRequest(source: PageSource, sessionId: string, github: GithubState | undefined): PullRequest | undefined {
  const session = github?.sessions[sessionId];
  const summary = primaryPullRequest(session);
  const kept = keptOf(source, sessionId);
  /** The pull request whose popover is open; the Host reads it every 30 seconds. */
  const open = useRef<{ sessionId: string; repo: string; number: number } | undefined>(undefined);
  const close = (): void => {
    if (open.current) void source.command("github.closeDetail", open.current);
    open.current = undefined;
  };
  useEffect(() => close, []);
  // News that comes while the popover is open is seen as it comes.
  const newsAt = summary?.activity?.at;
  useEffect(() => { if (newsAt !== undefined && open.current) void source.command("github.openDetail", open.current); }, [newsAt]);
  if (!github || !session || !summary) return undefined;

  const setAction = (action: ActionState): void => { kept.action.value = action; };
  const on = { sessionId, repo: summary.repo, number: summary.number };
  return {
    summary, session,
    inputs: { detail: isSame(session.detail, summary) ? session.detail : undefined, action: kept.action.value, askedAgain: kept.memory.askedAgain.value, laterAt: kept.memory.laterAt.value, handOffFailure: kept.handOffFailure.value, manageFailure: kept.manageFailure.value, watching: github.watching, styles: github.styles },
    run: (kind, args = {}) => {
      if (kept.action.peek().kind === "working") return;
      setAction({ kind: "working", action: kind, ...(args.login ? { login: args.login } : {}) });
      void source.command("github.action", { ...on, kind, ...args }).then((outcome) => {
        // Nobody knows how it ended: the pull request itself will tell.
        if (!outcome.ok && outcome.error.uncertain) return setAction({ kind: "idle" });
        // GitHub's own refusal is an answer; anything else is why there was none.
        const result = outcome.ok ? outcome.value : { ok: false, message: outcome.error.message };
        const message = result.message?.trim();
        if (!result.ok) return setAction({ kind: "failed", action: kind, ...(message ? { message } : {}) });
        if (kind === "addReviewer" && args.login) kept.memory.keep({ askedAgain: [...new Set([...kept.memory.askedAgain.peek(), args.login])] });
        setAction(kind === "merge" && message ? { kind: "notice", message } : { kind: "idle" });
      });
    },
    handOff: (choice = {}) => {
      kept.handOffFailure.value = undefined;
      void source.command("github.handOff", { ...on, ...choice }).then((outcome) => { if (!outcome.ok) kept.handOffFailure.value = outcome.error.message; });
    },
    manage: (change) => {
      kept.manageFailure.value = undefined;
      void source.command("github.setAutoManage", { ...on, ...change }).then((outcome) => { if (!outcome.ok) kept.manageFailure.value = outcome.error.message; });
    },
    later: () => { if (newsAt !== undefined) kept.memory.keep({ laterAt: newsAt }); },
    lookedOnGitHub: () => { if (newsAt !== undefined) void source.command("github.dismissActivity", on); },
    opened: () => {
      if (["failed", "notice"].includes(kept.action.peek().kind)) setAction({ kind: "idle" });
      kept.handOffFailure.value = undefined;
      kept.manageFailure.value = undefined;
      open.current = on;
      void source.command("github.openDetail", on);
    },
    closed: close,
  };
}
