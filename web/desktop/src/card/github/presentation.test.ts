/** PickyTests/PickyGithubPullRequestPresentationTests.swift. */
import { describe, expect, it } from "vitest";
import { DETAIL, github, pullRequest } from "../../testing/panels";
import {
  actionFailure, allowsLink, checklistOf, chipOf, clamped, eventOf, finishedNote, managedState, mergeButtonOf, mergeMethods, primaryPullRequest, reviewerRows, reviewOf, statusLineOf, stillAsked, styleChoices, type PopoverInputs, type Summary,
} from "./presentation";

const NOW = Date.parse("2026-12-20T03:00:00Z");
const inputs = (more: Partial<PopoverInputs> = {}): PopoverInputs => ({ action: { kind: "idle" }, askedAgain: new Set(), watching: true, styles: github().styles, now: NOW, locale: "en", ...more });
const chip = (more: Partial<Summary>, unread = true) => chipOf(pullRequest(more), { watching: true, unread });
const activity = (more: object): Partial<Summary> => ({ activity: { ...pullRequest().activity!, ...more } });

describe("the pull request a card shows", () => {
  // parity: P02-004
  it("is an open one before finished ones, then the newest", () => {
    const pulls = [pullRequest({ number: 9, state: "merged" }), pullRequest({ number: 3 }), pullRequest({ number: 5 })];
    expect(primaryPullRequest({ pullRequests: pulls })?.number).toBe(5);
    expect(primaryPullRequest({ pullRequests: [] })).toBeUndefined();
  });

  // parity: P02-016, P03-016, P22-180
  it("opens only safe addresses", () => {
    const bad = ["http://github.com/a", "https://me:pw@github.com/a", "https://github.com.evil.example/a", "https://notgithub.com", "javascript:1", undefined];
    expect(bad.map((url) => allowsLink(url))).toEqual([false, false, false, false, false, false]);
    expect([allowsLink("https://gist.github.com/a"), allowsLink("https://ci.example/7"), allowsLink("https://ci.example/7", "ciJob"), allowsLink("http://ci.example/7", "ciJob")]).toEqual([true, false, true, false]);
  });
});

describe("the chip", () => {
  // parity: P01-215, P01-216, P01-217, P02-072, P23-217
  it("has the review, conversations and CI of an open one, and only the word of a finished one", () => {
    expect(chip({})).toMatchObject({ state: "open", review: "changesRequested", unresolved: 5, ci: "failing", isUnread: true });
    expect(chip({}).word).toBeUndefined();
    expect(chip({ state: "merged" })).toMatchObject({ word: "hud.context.pr.state.merged", review: "none", unresolved: 0, ci: "none" });
    expect(chip({ isDraft: true })).toMatchObject({ state: "draft", ci: "failing" });
    expect(chip({ unreadable: true })).toMatchObject({ review: "none", ci: "none", isUnread: false });
    expect(chip({ reviewDecision: "approved" })).toMatchObject({ review: "waiting", approvals: { approved: 1, total: 3 } });
    expect(chip({}, false).isUnread).toBe(false);
  });

  // parity: P02-053, P23-220
  it("counts only people, and someone asked again has not approved", () => {
    const review = (verdict: "approved" | "commented", login: string, isBot = false) => ({ login, verdict, reviewedBeforeHead: false, isBot });
    const of = (reviewers: Summary["reviewers"], requestedReviewers: string[], reviewDecision: Summary["reviewDecision"] = "none") => reviewOf(pullRequest({ reviewers, requestedReviewers, reviewDecision }));
    expect([of([], []), of([], ["a"]), of([review("approved", "a")], []), of([review("approved", "a"), review("commented", "bot", true)], []), of([review("approved", "a"), review("approved", "b")], ["b"], "approved")]).toEqual(["none", "waiting", "approved", "approved", "waiting"]);
  });
});

describe("what is new", () => {
  // parity: P02-036, P02-038, P02-039, P02-040, P02-041
  it("is offered, queued, folded away or being worked on", () => {
    const mode = (more: Partial<Summary>, input: Partial<PopoverInputs> = {}) => eventOf(pullRequest(more), inputs(input))?.mode;
    expect(mode({})).toBe("manual");
    expect(mode({ autoManage: true })).toBe("queued");
    expect([mode({ autoManage: true, autoManagePaused: true }), mode({ autoManage: true, state: "merged" }), mode({ autoManage: true, ...activity({ kind: "ci", ciAttempts: 5 }) })]).toEqual(["manual", "manual", "manual"]);
    expect(mode({}, { laterAt: pullRequest().activity!.at })).toBe("collapsed");
    expect([mode(activity({ handling: "asking" })), mode(activity({ handling: "handed", styleName: "x" }))]).toEqual(["asking", "handed"]);
    expect([mode({}, { watching: false }), mode({ activity: null }), mode({ unreadable: true })]).toEqual([undefined, undefined, undefined]);
  });

  // parity: P23-221, P23-222
  it("says what kind it is, who, how much, which job and how often, and what the Pickle does with it", () => {
    const none = { reviews: 0, comments: 0, ciFailures: 0, approvals: 0, ciPasses: 0, conflicts: 0 };
    const box = (more: object, pull: Partial<Summary> = {}) => eventOf(pullRequest({ reviewers: [], ...pull, ...activity({ counts: none, failingJob: undefined, ...more }) }), inputs())!;
    const titles = (["review", "ci", "conflict", "comment", "approval", "ciPassed"] as const).map((kind) => box({ kind }).title);
    expect(titles.map((title) => title.replace("hud.github.pr.event.title.", ""))).toEqual(["review", "ci", "conflict", "comment", "approval", "ciPassed"]);
    expect(box({ kind: "ci", counts: { ...none, ciFailures: 2 }, failingJob: "lint" }).detail).toMatch(/ciFailures\.other \u00b7 lint \u00b7 /);
    expect([box({ kind: "ci", ciAttempts: 4 }, { autoManage: true }).mode, box({ kind: "ci", ciAttempts: 5 }, { autoManage: true }).mode, box({ kind: "ci", ciAttempts: 5 }).title]).toEqual(["queued", "manual", "hud.github.pr.event.title.ciStopped"]);
    expect((["none", "asking", "acting", "handed"] as const).map((handling) => box({ handling, styleName: "Mine" }).working)).toEqual([undefined, "hud.github.pr.event.asking", "hud.github.pr.event.acting", "hud.github.pr.event.handed"]);
  });

  // parity: P02-037, P02-048
  it("is named by what came, and keeps the Host's refusal where the button is", () => {
    expect(eventOf(pullRequest(), inputs())!.title).toBe("hud.github.pr.event.title.changesRequested");
    expect(eventOf(pullRequest(activity({ kind: "ci", ciAttempts: 6 })), inputs())!.title).toBe("hud.github.pr.event.title.ciStopped");
    expect(eventOf(pullRequest(), inputs({ handOffFailure: " " }))!.failure!.detail).toBe("hud.github.pr.failed.handOff.unknown");
    expect(eventOf(pullRequest({ autoManage: true }), inputs({ handOffFailure: "no" }))!.failure).toBeUndefined();
  });
});

describe("the checklist", () => {
  // parity: P02-054, P02-055, P22-176, P23-220
  it("lists reviewers, then who was asked, and offers to ask again after new commits", () => {
    const rows = reviewerRows(pullRequest(), new Set(), { kind: "idle" });
    expect(rows.map(({ login, canAskAgain, hasNewCommits }) => [login, canAskAgain, hasNewCommits])).toEqual([["lee-lead", true, true], ["kim", false, false], ["park", false, false]]);
    expect(reviewerRows(pullRequest({ viewerCanWrite: false }), new Set(), { kind: "idle" })[0]!.canAskAgain).toBe(false);
    expect(reviewerRows(pullRequest(), new Set(), { kind: "working", action: "addReviewer", login: "lee-lead" })[0]!.isSending).toBe(true);
    expect(reviewerRows(pullRequest(), new Set(["lee-lead"]), { kind: "idle" })[0]!.status).toBe("hud.github.pr.reviews.requestedNow");
    const asked = new Set(["lee-lead", "kim"]);
    expect([...stillAsked(asked, pullRequest({ requestedReviewers: ["lee-lead", "kim"] }))]).toEqual(["lee-lead"]);
    // A bot is in the list, though it does not count.
    const bot = { login: "review-bot", verdict: "commented" as const, reviewedBeforeHead: false, isBot: true };
    expect(reviewerRows(pullRequest({ reviewers: [bot], requestedReviewers: [] }), new Set(), { kind: "idle" }).map(({ login, status }) => [login, status])).toEqual([["review-bot", "hud.github.pr.review.commented"]]);
    // The request was withdrawn.
    expect([...stillAsked(new Set(["lee-lead"]), pullRequest({ requestedReviewers: ["park"] }))]).toEqual([]);
  });

  // parity: P02-050, P02-056, P02-058, P02-060, P23-223
  it("opens what has to be fixed, and holds the rows' places until they come", () => {
    const loading = checklistOf(pullRequest(), inputs());
    expect([[...loading.opensAtFirst], loading.threads?.placeholders, loading.ci?.placeholders]).toEqual([["threads", "ci"], 3, 3]);
    const loaded = checklistOf(pullRequest(), inputs({ detail: DETAIL }));
    expect(loaded.threads).toMatchObject({ more: 2, placeholders: 0, rows: [{ location: "src/checkout/cart/totals/discount.ts:42" }, { location: "src/cart.ts", isOutdated: true }, { words: "@lee-lead \u00b7 And the docs?" }] });
    expect(loaded.threads!.rows[1]!.url).toBeUndefined();
    expect(loaded.threads!.rows.map(({ replies }) => replies)).toEqual(["hud.github.pr.threads.replies.other", undefined, undefined]);
    const more = checklistOf(pullRequest(), inputs({ detail: { ...DETAIL, threads: [...DETAIL.threads, ...DETAIL.threads] } }));
    expect(more.threads!.rows).toHaveLength(3);
    expect([loaded.ci!.passed, loaded.ci!.jobs.length]).toEqual(["hud.github.pr.ci.passedRow", 3]);
    expect(loaded.ci!.jobs.map(({ name, url }) => [name, url !== undefined])).toEqual([["lint", true], ["e2e", true], ["deploy", false]]);
    const quiet = checklistOf(pullRequest({ threads: { unresolved: 0, total: 3 }, ci: { state: "none", total: 0, passed: 0, failing: 0, running: 0 } }), inputs());
    expect([quiet.threads, quiet.ci, quiet.opensAtFirst.size]).toEqual([undefined, undefined, 0]);
  });
});

describe("the merge", () => {
  // parity: P02-017, P02-018, P02-020, P02-021, P02-022, P02-029, P02-031, P02-032
  it("says what it waits on, with the one button that moves it on", () => {
    const at = (more: Partial<Summary>, input: Partial<PopoverInputs> = {}) => {
      const [summary, all] = [pullRequest({ activity: null, ...more }), inputs(input)];
      return [statusLineOf(summary)?.text.split(".").at(-1), mergeButtonOf(summary, all.action, eventOf(summary, all))];
    };
    expect(at({})).toMatchObject(["changesAndCI", { kind: "enableAutoMerge", isPrimary: false }]);
    expect(at({ repository: { ...pullRequest().repository, autoMergeAllowed: false } })[1]).toEqual({ kind: "none" });
    expect(at({ mergeStateStatus: "CLEAN" })).toMatchObject(["ready", { kind: "merge", isPrimary: true, methods: { selected: "squash", allowed: ["merge", "squash"] } }]);
    expect(at({ mergeStateStatus: "CLEAN" }, { action: { kind: "failed", action: "merge" } })[1]).toMatchObject({ isPrimary: false });
    expect(at({ mergeStateStatus: "CLEAN", activity: pullRequest().activity })[1]).toMatchObject({ isPrimary: false });
    expect(at({ mergeStateStatus: "CLEAN", viewerCanWrite: false })).toEqual(["ready", { kind: "none" }]);
    expect(at({ mergeStateStatus: "BEHIND" })).toMatchObject(["behind", { kind: "updateBranch", isPrimary: true }]);
    // parity: P23-226
    expect([{ mergeStateStatus: "BEHIND" as const }, {}, { autoMerge: { enabledBy: "me" } }].map((more) => at({ ...more, viewerCanWrite: false })[1])).toEqual([{ kind: "none" }, { kind: "none" }, { kind: "none" }]);
    expect(at({ autoMerge: { enabledBy: "me" } })).toEqual(["on", { kind: "disableAutoMerge" }]);
    expect(at({ mergeStateStatus: "UNKNOWN" })).toEqual([undefined, { kind: "none" }]);
    expect(mergeMethods(pullRequest({ repository: { ...pullRequest().repository, mergeMethods: ["rebase"] } }))).toEqual({ selected: "rebase", allowed: ["rebase"] });
  });

  // parity: P02-035
  it("fails in GitHub's own words, except when a commit came in between", () => {
    const detail = (message?: string) => actionFailure({ kind: "failed", action: "merge", ...(message ? { message } : {}) })!.detail;
    expect([detail("Base branch policy"), detail("GraphQL: Head branch was modified. Review"), detail()]).toEqual(["Base branch policy", "hud.github.pr.failed.headMoved", "hud.github.pr.failed.unknown"]);
  });
});

describe("auto-management", () => {
  // parity: P02-064, P02-071, P23-231
  it("lists the pull request's own style before the Host sent its list, and says what a finished one still does", () => {
    expect(styleChoices(pullRequest({ responseStyleId: "mine", responseStyleName: "Mine" }), []).map(({ id, isChosen }) => [id, isChosen])).toEqual([["mine", true]]);
    expect(styleChoices(pullRequest(), github().styles).map(({ id, isChosen, preview }) => [id, isChosen, preview])).toEqual([["ask", true, "Ask the user how to respond."], ["act", false, "Respond."]]);
    expect([finishedNote(pullRequest(), "en"), finishedNote(pullRequest({ state: "closed" }), "en"), finishedNote(pullRequest({ state: "merged", followUntil: "2026-12-27T00:00:00Z" }), "en")]).toEqual([undefined, "hud.github.pr.follow.finished.closed", expect.stringContaining("finished.until")]);
  });

  // parity: P04-038
  it("marks the dock's row while one is managed, and as paused only when all are", () => {
    const of = (...pulls: Array<Partial<Summary>>) => managedState({ pullRequests: pulls.map((more) => pullRequest({ autoManage: true, ...more })) }, true);
    expect([of({}), of({ autoManagePaused: true }), of({ autoManagePaused: true }, {}), of({ state: "merged" }), of({ unreadable: true }), of({ autoManage: false })]).toEqual(["managing", "paused", "managing", undefined, undefined, undefined]);
    expect(managedState({ pullRequests: [pullRequest({ autoManage: true })] }, false)).toBeUndefined();
  });

  // parity: P01-223, P22-191
  it("cuts a note without splitting an emoji", () => {
    expect([clamped("abc", 5), clamped("abcdef", 5), clamped("abcd\u{1f600}", 5)]).toEqual(["abc", "abcde", "abcd"]);
  });
});
