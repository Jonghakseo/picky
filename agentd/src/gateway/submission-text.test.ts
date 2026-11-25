/**
 * The text that reaches the daemon when the phone sends attachments. Port of
 * `PickyConversationComposerView.submissionText`, so the Mac composer and the
 * phone produce the same message for the same input.
 */
import { describe, expect, it } from "vitest";
import { parseUserBashInput } from "../domain/user-bash-format.js";
import { appendAttachmentPaths, bashCommandIn, submissionTextWithAttachments } from "./submission-text.js";

describe("submission text with attachments", () => {
  it("puts each uploaded path on its own line after the draft", () => {
    expect(submissionTextWithAttachments("이 화면 좀 봐 줘", ["/tmp/a.png", "/tmp/b.png"]))
      .toBe("이 화면 좀 봐 줘\n/tmp/a.png\n/tmp/b.png");
  });

  it("sends only the paths when the draft is empty", () => {
    expect(submissionTextWithAttachments("   ", ["/tmp/a.png"])).toBe("/tmp/a.png");
  });

  it("leaves a draft without attachments untouched apart from trimming", () => {
    expect(submissionTextWithAttachments("  hello  ", [])).toBe("hello");
    expect(submissionTextWithAttachments("!ls", [])).toBe("!ls");
  });

  it("puts the paths first so an attached `!` draft never becomes a shell command", () => {
    expect(submissionTextWithAttachments("!중요", ["/tmp/a.png"])).toBe("/tmp/a.png\n!중요");
    expect(submissionTextWithAttachments("!!ls", ["/tmp/a.png", "/tmp/b.txt"])).toBe("/tmp/a.png\n/tmp/b.txt\n!!ls");
  });

  it("is an ordinary message to agentd when a `!` draft carries attachments, however the text is trimmed on the way", () => {
    // agentd decides with parseUserBashInput. Without the reordering it would run
    // `ls` and then the attached file's path as a second command.
    const sent = submissionTextWithAttachments("  !ls  ", ["/tmp/run-me.sh"]);
    expect(parseUserBashInput(sent)).toBeUndefined();
    expect(parseUserBashInput(sent.trim())).toBeUndefined();
    expect(parseUserBashInput(`  ${sent}\n`)).toBeUndefined();
    // The same draft without attachments is still a shell command.
    expect(parseUserBashInput(submissionTextWithAttachments("!ls", []))).toEqual({ command: "ls", excludeFromContext: false });
  });

  it("ignores blank upload paths", () => {
    expect(submissionTextWithAttachments("보고서", ["  ", "/tmp/a.png", ""])).toBe("보고서\n/tmp/a.png");
    // With no path left there is no attachment, so the draft goes out as typed.
    expect(submissionTextWithAttachments("!ls", ["   "])).toBe("!ls");
  });

  it("does not add a second newline when the draft already ends with one", () => {
    expect(appendAttachmentPaths("hello\n", ["/tmp/a.png"])).toBe("hello\n/tmp/a.png");
  });
});

describe("shell messages in the audit log", () => {
  it("reports the command behind `!` and `!!`", () => {
    expect(bashCommandIn("!git status")).toBe("git status");
    expect(bashCommandIn("!! rm -rf build")).toBe("rm -rf build");
    expect(bashCommandIn("  !ls -al  ")).toBe("ls -al");
  });

  it("reports nothing for ordinary messages or an empty shortcut", () => {
    expect(bashCommandIn("just a message")).toBeUndefined();
    expect(bashCommandIn("!")).toBeUndefined();
    expect(bashCommandIn("!!   ")).toBeUndefined();
    // Leading whitespace does not disarm the shortcut for agentd, so the log reports it too.
    expect(bashCommandIn(" !rm -rf build")).toBe("rm -rf build");
    // A `!` draft sent with attachments is an ordinary message.
    expect(bashCommandIn(submissionTextWithAttachments("!rm -rf build", ["/tmp/a.png"]))).toBeUndefined();
  });
});
