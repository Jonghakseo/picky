import { expect, it } from "vitest";
import { launchArgument, readLaunchArgument, toastXml } from "./notices";

it("a click on a toast of an earlier run still says what it is about", () => {
  for (const about of [{ kind: "session", sessionId: "session-1" }, { kind: "inbox", itemId: "mail 1&2=한글" }, { kind: "meeting", meetingId: "m_1" }, { kind: "remote" }] as const) {
    expect(readLaunchArgument(launchArgument({ id: "x:waiting:q&1", about }))).toEqual({ noticeId: "x:waiting:q&1", target: about });
  }
  for (const argument of ["", "https://notice?id=1&session=2", "picky://notice", "picky://notice?id=1", "picky://hub/vault"]) expect(readLaunchArgument(argument)).toBeUndefined();
});

it("text of an agent stays text in the toast", () => {
  const xml = toastXml({ id: "1", title: "a <b> & \"c\"", subtitle: "", body: "line\u0000 1\n한글 \u{1f600}</text>", silent: true, about: { kind: "session", sessionId: "2" } }, "picky://notice?id=1&pickle=2");
  expect(xml).toContain("<text>a &#60;b&#62; &#38; &#34;c&#34;</text><text>line 1\n한글 \u{1f600}&#60;/text&#62;</text>");
  expect(xml).toContain('launch="picky://notice?id=1&#38;pickle=2"');
  expect(xml).toContain('<audio silent="true"/>');
  expect(toastXml({ id: "1", title: "t", body: "b", about: { kind: "session", sessionId: "2" } }, "x")).not.toContain("audio");
});
