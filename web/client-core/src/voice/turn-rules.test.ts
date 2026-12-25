import { describe, expect, it } from "vitest";
import { selectedDisplays } from "./context-capture";
import type { RunningConversation, RouteTransition } from "./shortcut-route";
import { routePress, routeRelease, routeReset } from "./shortcut-route";

/** Every test of `PickyVoiceShortcutRoutePolicyTests`. */
describe("the talk key while a meeting runs", () => {
  const during = (...steps: readonly (RunningConversation | "release" | "reset")[]): RouteTransition["effects"][] => {
    let route: RouteTransition["route"];
    return steps.map((step) => {
      const next = step === "release" ? routeRelease(route) : step === "reset" ? routeReset(route) : routePress(route, step);
      ({ route } = next);
      return next.effects;
    });
  };
  const main = { type: "main" };
  const key = (isDown: boolean) => ({ type: "meetingKey", isDown });
  const hold = (isHeld: boolean) => ({ type: "holdMeetingListening", isHeld });
  const quiet = { type: "stopMainSpeech" };

  it("is Picky's without a conversation", () => expect(during("none", "release")).toEqual([[main], [main]]));
  // parity: P13-172, P17-085
  it("is the meeting's when it is push to talk", () => expect(during("pushToTalk", "release")).toEqual([[quiet, key(true)], [key(false)]]));
  // parity: P13-173, P17-083
  it("makes a hands-free meeting wait", () => expect(during("handsFree", "release")).toEqual([[hold(true), main], [main, hold(false)]]));
  // parity: P13-174
  it("comes up where it went down, and a bounce changes nothing", () => {
    expect(during("none", "release", "pushToTalk")).toEqual([[main], [main], [quiet, key(true)]]);
    expect(during("pushToTalk", "none", "release")).toEqual([[quiet, key(true)], [], [key(false)]]);
  });
  // parity: P13-175
  it("is let go in the meeting after a reset", () => {
    expect(during("pushToTalk", "reset", "none")).toEqual([[quiet, key(true)], [key(false)], [main]]);
    expect(during("handsFree", "reset", "none")).toEqual([[hold(true), main], [hold(false)], [main]]);
  });
});

describe("the displays that are sent", () => {
  const [left, right] = [{ id: "left", frame: { x: 0, y: 0, width: 100, height: 100 } }, { id: "right", frame: { x: 100, y: 0, width: 100, height: 100 } }];
  const choose = (input: Partial<Parameters<typeof selectedDisplays>[0]>): string[] => selectedDisplays({ scope: "focusedScreen", onlyWhenInked: false, displays: [left, right], inkPoints: [], pointer: { x: 150, y: 50 }, ...input });
  const ink = [{ x: 10, y: 10 }];

  // parity: P20-038
  it("are the pointer's, those drawn on, or all", () => {
    expect([choose({}), choose({ inkPoints: ink }), choose({ scope: "allScreens" })]).toEqual([["right"], ["left", "right"], ["left", "right"]]);
    // Without a pointer: what was drawn on, else the first.
    expect([choose({ pointer: undefined }), choose({ pointer: undefined, inkPoints: [{ x: 110, y: 1 }] })]).toEqual([["left"], ["right"]]);
  });

  // parity: P20-040
  it("are only those drawn on if the user wants that, unless they chose one by hand", () => {
    expect([choose({ onlyWhenInked: true }), choose({ onlyWhenInked: true, inkPoints: ink })]).toEqual([[], ["left"]]);
    const overrides = new Map([["left", "excluded"], ["right", "included"]] as const);
    expect(choose({ onlyWhenInked: true, inkPoints: ink, overrides })).toEqual(["right"]);
  });
});
