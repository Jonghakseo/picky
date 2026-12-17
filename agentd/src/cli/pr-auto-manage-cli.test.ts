import { describe, expect, it } from "vitest";
import type { GithubFollowedPullRequest } from "../host/github/protocol.js";
import { registerPrAutoManageCommand } from "./pr-auto-manage-cli.js";
import { runFakeCli, session, sessionHandlers, type FakeHandler } from "./__tests__/fake-cli-deps.js";
import { PickyCliServerError } from "./ws-client.js";

const STYLES = [
  { id: "ask", name: "Ask first", instruction: "Ask.", builtIn: "ask", isDefault: true },
  { id: "act", name: "Act on its own", instruction: "Act.", builtIn: "act", isDefault: false },
  { id: "actAndMerge", name: "Act and merge", instruction: "Act, then merge.", builtIn: "actAndMerge", isDefault: false },
  { id: "style-7c1", name: "Careful", instruction: "Small steps.", isDefault: false },
];

function pr(overrides: Partial<GithubFollowedPullRequest> = {}): GithubFollowedPullRequest {
  return {
    repo: "orbitlab/picky",
    number: 812,
    url: "https://github.com/orbitlab/picky/pull/812",
    title: "Watch pull requests",
    state: "open",
    autoManage: false,
    autoManagePaused: false,
    responseStyleId: "ask",
    responseStyleName: "Ask first",
    ...overrides,
  };
}

/**
 * A Host whose Pickle `p-1` follows `followed`. `githubSetAutoManage` applies the change the way the Host's follow does, so the second
 * read shows it; `refuse` answers it with the Host's error instead.
 */
function host(followed: GithubFollowedPullRequest[], options: { watching?: boolean; refuse?: PickyCliServerError } = {}): Record<string, FakeHandler> {
  let current = followed;
  return {
    ...sessionHandlers([session({ id: "p-1", title: "PR work" })]),
    githubFollowedPullRequests: (frame) => ({ type: "githubFollowedPullRequests", sessionId: frame.sessionId, watching: options.watching ?? true, pullRequests: frame.sessionId === "p-1" ? current : [] }),
    githubResponseStyles: () => ({ type: "githubResponseStylesUpdated", revision: 1, language: "en", defaultStyleId: "ask", styles: STYLES }),
    githubSetAutoManage: (frame) => {
      if (options.refuse) return options.refuse;
      current = current.map((entry) => {
        if (entry.repo !== frame.repo || entry.number !== frame.number) return entry;
        const style = STYLES.find((candidate) => candidate.id === frame.styleId);
        const note = frame.note === undefined ? entry.note : frame.note === "" ? undefined : (frame.note as string);
        const { note: _old, ...rest } = entry;
        return {
          ...rest,
          ...(frame.on === undefined ? {} : { autoManage: frame.on as boolean, autoManagePaused: frame.on === true ? false : entry.autoManagePaused }),
          ...(style ? { responseStyleId: style.id, responseStyleName: style.name } : {}),
          ...(note === undefined ? {} : { note }),
        };
      });
      return { type: "ack" };
    },
  };
}

const sets = (frames: Array<{ type: string }>) => frames.filter((frame) => frame.type === "githubSetAutoManage");
const PICKLE_ENV = { PICKY_CLI_CONTEXT: JSON.stringify({ bindingId: "b-1", sessionId: "p-1", piSessionId: "pi-1", generation: 0 }), PI_SESSION_ID: "pi-1" };

describe("picky pr-auto-manage", () => {
  it("prints the switch, style, note, and pause of every pull request the Pickle watches, and changes nothing", async () => {
    const result = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "PR work"], host([
      pr({ autoManage: true, autoManagePaused: true, responseStyleId: "act", responseStyleName: "Act on its own", note: "Run e2e" }),
      pr({ repo: "orbitlab/docs", number: 77, url: "https://github.com/orbitlab/docs/pull/77", title: undefined, state: "merged" }),
    ]));
    expect(result.failure).toBeUndefined();
    expect(result.out).toBe([
      "orbitlab/picky#812\topen\tWatch pull requests",
      "  auto-manage: on, paused by the safety net (more than 30 hand-offs in a day); `on` turns it back on",
      "  style: act (Act on its own)",
      "  note: Run e2e",
      "  https://github.com/orbitlab/picky/pull/812",
      "orbitlab/docs#77\tmerged",
      "  auto-manage: off",
      "  style: ask (Ask first)",
      "  https://github.com/orbitlab/docs/pull/77",
      "",
    ].join("\n"));
    expect(sets(result.frames)).toEqual([]);
  });

  it("turns it on with a style named by id or name, as the popover's switch does, and prints what the Host then holds", async () => {
    const result = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1", "on", "--style", "act and merge", "--json"], host([pr()]));
    expect(sets(result.frames)).toEqual([{ type: "githubSetAutoManage", sessionId: "p-1", repo: "orbitlab/picky", number: 812, on: true, styleId: "actAndMerge" }]);
    expect(JSON.parse(result.out)).toEqual({ schemaVersion: 1, sessionId: "p-1", watching: true, changed: true, pullRequests: [pr({ autoManage: true, responseStyleId: "actAndMerge", responseStyleName: "Act and merge" })] });

    const text = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1", "on", "--style", "style-7c1"], host([pr()]));
    expect(sets(text.frames)).toMatchObject([{ on: true, styleId: "style-7c1" }]);
    expect(text.out).toContain("Updated orbitlab/picky#812 of Pickle p-1\n");
    expect(text.out).toContain("  auto-manage: on\n  style: style-7c1 (Careful)\n");
    expect(text.out).toContain("goes to the Pickle now");
  });

  it("changes only the style or the note when no state is given, and clears the note with an empty one", async () => {
    const running = pr({ autoManage: true, note: "old" });
    const result = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1", "--style", "act", "--note", ""], host([running]));
    expect(sets(result.frames)).toEqual([{ type: "githubSetAutoManage", sessionId: "p-1", repo: "orbitlab/picky", number: 812, styleId: "act", note: "" }]);
    expect(result.out).not.toContain("note:");
    expect(result.out).not.toContain("goes to the Pickle now");
  });

  it("acts on the Pickle it runs in with --self, without looking the Pickle up", async () => {
    const result = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "--self", "off"], host([pr({ autoManage: true })]), { env: PICKLE_ENV });
    expect(result.frames.map((frame) => frame.type)).toEqual(["githubFollowedPullRequests", "githubSetAutoManage", "githubFollowedPullRequests"]);
    expect(sets(result.frames)).toMatchObject([{ sessionId: "p-1", on: false }]);

    const outside = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "--self", "on"], host([pr()]));
    expect(outside.failure?.code).toBe(64);
    expect(outside.frames).toEqual([]);
  });

  it("refuses a change when the Pickle watches no pull request, or several without --pr, and names them", async () => {
    const none = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1", "on"], host([]));
    expect(none.failure).toMatchObject({ code: 1, message: expect.stringContaining("Pickle p-1 watches no pull request") });

    const two = [pr(), pr({ repo: "orbitlab/docs", number: 77, url: "https://github.com/orbitlab/docs/pull/77", title: "Docs" })];
    const several = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1", "on"], host(two));
    expect(several.failure).toEqual({ code: 1, message: "Pickle p-1 watches several pull requests; pass --pr with one of:\norbitlab/picky#812\topen\tWatch pull requests\norbitlab/docs#77\topen\tDocs" });
    expect(sets([...none.frames, ...several.frames])).toEqual([]);

    const named = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1", "on", "--pr", "https://github.com/orbitlab/docs/pull/77"], host(two));
    expect(sets(named.frames)).toMatchObject([{ repo: "orbitlab/docs", number: 77, on: true }]);
    const notWatched = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1", "on", "--pr", "#5"], host(two));
    expect(notWatched.failure).toMatchObject({ code: 1, message: expect.stringContaining("Pickle p-1 does not watch #5. It watches:") });
  });

  it("takes the only open one of several, since a merged or closed one cannot be turned on", async () => {
    const result = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1", "on"], host([pr({ number: 700, state: "merged" }), pr()]));
    expect(sets(result.frames)).toMatchObject([{ number: 812, on: true }]);
  });

  it("refuses a style that does not exist with the styles to choose from, and a bad state, before changing anything", async () => {
    const style = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1", "on", "--style", "yolo"], host([pr()]));
    expect(style.failure).toEqual({ code: 64, message: "No response style matches \"yolo\". Styles:\nask\tAsk first\tdefault\nact\tAct on its own\nactAndMerge\tAct and merge\nstyle-7c1\tCareful" });
    const state = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1", "maybe"], host([pr()]));
    expect(state.failure?.code).toBe(64);
    const bare = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "on"], host([pr()]));
    expect(bare.failure?.code).toBe(64);
    expect(sets([...style.frames, ...state.frames, ...bare.frames])).toEqual([]);
  });

  it("passes the Host's refusal on, and says when PR watching is off in the GitHub card", async () => {
    const refused = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1", "on"], host([pr()], { watching: false, refuse: new PickyCliServerError("githubInvalid", "Watch PRs is switched off in the GitHub card.") }));
    expect(refused.error).toBeInstanceOf(PickyCliServerError);
    expect(refused.error?.message).toBe("Watch PRs is switched off in the GitHub card.");

    const shown = await runFakeCli(registerPrAutoManageCommand, ["pr-auto-manage", "p-1"], host([pr()], { watching: false }));
    expect(shown.out).toContain("PR watching is off in Picky's GitHub card");
  });
});
