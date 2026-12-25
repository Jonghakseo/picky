import { expect, it } from "vitest";
import { launchArgument, readLaunchArgument, targetOf, toastXml } from "./notices";

it("a click on a toast of an earlier run still says what it is about", () => {
  const completions = [{ completionId: "done-1", sessionId: "session-1" }];
  const about = (id: string) => readLaunchArgument(launchArgument(id, targetOf(id, completions)));
  expect(about("done-1")).toEqual({ noticeId: "done-1", target: { kind: "pickle", sessionId: "session-1" } });
  expect(about("session-2:failed")).toEqual({ noticeId: "session-2:failed", target: { kind: "pickle", sessionId: "session-2" } });
  expect(about("session-2:waiting:q:1")?.target).toEqual({ kind: "pickle", sessionId: "session-2" });
  expect(about("inbox:mail 1&2")?.target).toEqual({ kind: "hub", url: "picky://inbox/mail%201%262" });
  expect(about("something else")).toEqual({ noticeId: "something else" });
  for (const argument of ["", "https://notice?id=1", "picky://notice", "picky://hub/vault"]) expect(readLaunchArgument(argument)).toBeUndefined();
});

it("text of an agent stays text in the toast", () => {
  const xml = toastXml({ id: "1", title: "a <b> & \"c\"", subtitle: "", body: "line\u0000 1\n한글 \u{1f600}</text>", silent: true }, "picky://notice?id=1&pickle=2");
  expect(xml).toContain("<text>a &#60;b&#62; &#38; &#34;c&#34;</text><text>line 1\n한글 \u{1f600}&#60;/text&#62;</text>");
  expect(xml).toContain('launch="picky://notice?id=1&#38;pickle=2"');
  expect(xml).toContain('<audio silent="true"/>');
  expect(toastXml({ id: "1", title: "t", body: "b" }, "x")).not.toContain("audio");
});
