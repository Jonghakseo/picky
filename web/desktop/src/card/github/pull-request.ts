/**
 * One Pickle's pull request as its card uses it: the `github` topic, the popover's last action, and the commands behind the buttons
 * (Picky/Sessions/PickyGithubPullRequestStore.swift). Nothing here is sent twice, and only the Host's answer ends an action.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { CommandArgs, GithubSession, GithubState } from "../../../../client-core/src/page/protocol";
import type { PageSource } from "../../page/source";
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

export function usePullRequest(source: PageSource, sessionId: string, github: GithubState | undefined): PullRequest | undefined {
  const session = github?.sessions[sessionId];
  const summary = primaryPullRequest(session);
  const [action, setAction] = useState<ActionState>({ kind: "idle" });
  const [askedAgain, setAskedAgain] = useState<ReadonlySet<string>>(new Set());
  const [laterAt, setLaterAt] = useState<string | undefined>(undefined);
  const [handOffFailure, setHandOffFailure] = useState<string | undefined>(undefined);
  const [manageFailure, setManageFailure] = useState<string | undefined>(undefined);
  const isWorking = useRef(false);
  /** The pull request whose popover is open; the Host reads it every 30 seconds. */
  const open = useRef<{ sessionId: string; repo: string; number: number } | undefined>(undefined);
  const close = (): void => {
    if (open.current) void source.command("github.closeDetail", open.current);
    open.current = undefined;
  };
  useEffect(() => close, []);
  useEffect(() => { if (summary) setAskedAgain((asked) => stillAsked(asked, summary)); }, [summary]);
  // News that comes while the popover is open is seen as it comes.
  const newsAt = summary?.activity?.at;
  useEffect(() => { if (newsAt !== undefined && open.current) void source.command("github.openDetail", open.current); }, [newsAt]);
  if (!github || !session || !summary) return undefined;

  const on = { sessionId, repo: summary.repo, number: summary.number };
  return {
    summary, session,
    inputs: { detail: isSame(session.detail, summary) ? session.detail : undefined, action, askedAgain, laterAt, handOffFailure, manageFailure, watching: github.watching, styles: github.styles },
    run: (kind, args = {}) => {
      if (isWorking.current) return;
      isWorking.current = true;
      setAction({ kind: "working", action: kind, ...(args.login ? { login: args.login } : {}) });
      void source.command("github.action", { ...on, kind, ...args }).then((outcome) => {
        isWorking.current = false;
        // Nobody knows how it ended: the pull request itself will tell.
        if (!outcome.ok && outcome.error.uncertain) return setAction({ kind: "idle" });
        // GitHub's own refusal is an answer; anything else is why there was none.
        const result = outcome.ok ? outcome.value : { ok: false, message: outcome.error.message };
        const message = result.message?.trim();
        if (!result.ok) return setAction({ kind: "failed", action: kind, ...(message ? { message } : {}) });
        if (kind === "addReviewer" && args.login) setAskedAgain((asked) => new Set([...asked, args.login!]));
        setAction(kind === "merge" && message ? { kind: "notice", message } : { kind: "idle" });
      });
    },
    handOff: (choice = {}) => {
      setHandOffFailure(undefined);
      void source.command("github.handOff", { ...on, ...choice }).then((outcome) => { if (!outcome.ok) setHandOffFailure(outcome.error.message); });
    },
    manage: (change) => {
      setManageFailure(undefined);
      void source.command("github.setAutoManage", { ...on, ...change }).then((outcome) => { if (!outcome.ok) setManageFailure(outcome.error.message); });
    },
    later: () => setLaterAt(newsAt),
    lookedOnGitHub: () => { if (newsAt !== undefined) void source.command("github.dismissActivity", on); },
    opened: () => {
      setAction((held) => (held.kind === "failed" || held.kind === "notice" ? { kind: "idle" } : held));
      setHandOffFailure(undefined);
      setManageFailure(undefined);
      open.current = on;
      void source.command("github.openDetail", on);
    },
    closed: close,
  };
}
