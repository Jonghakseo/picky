import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildFeedbackCommand, FeedbackInputError } from "./feedback-cli.js";

const defaults = { category: "bug", diagnostics: "logs" };

describe("picky feedback input", () => {
  it("resolves attachments against the caller's folder, since the app does not share it", () => {
    const cwd = mkdtempSync(join(tmpdir(), "picky-feedback-"));
    writeFileSync(join(cwd, "shot.png"), "png");
    const command = buildFeedbackCommand("  Dock froze  ", undefined, { ...defaults, attach: ["shot.png", "./shot.png"] }, cwd);
    expect(command).toEqual({
      type: "submitFeedback",
      category: "bug",
      message: "Dock froze",
      diagnostics: "logsOnly",
      attachmentPaths: [join(cwd, "shot.png")],
    });
  });

  it("takes a multi-line report from standard input", () => {
    const command = buildFeedbackCommand(undefined, "What happened: x\nExpected: y\n", { ...defaults, stdin: true, diagnostics: "off" }, "/");
    expect(command.message).toBe("What happened: x\nExpected: y");
    expect(command.diagnostics).toBe("off");
  });

  it.each([
    ["an empty report", undefined, undefined, {}],
    ["both an argument and --stdin", "text", "more", { stdin: true }],
    ["a missing attachment", "text", undefined, { attach: ["/no/such/file.png"] }],
    ["a folder as an attachment", "text", undefined, { attach: [tmpdir()] }],
  ])("refuses %s before reaching Picky", (_label, argument, stdin, extra) => {
    expect(() => buildFeedbackCommand(argument, stdin, { ...defaults, ...extra }, "/")).toThrow(FeedbackInputError);
  });

  it("refuses more files than the feedback form allows", () => {
    const cwd = mkdtempSync(join(tmpdir(), "picky-feedback-"));
    mkdirSync(join(cwd, "files"));
    const files = Array.from({ length: 6 }, (_, index) => {
      const path = join(cwd, "files", `${index}.png`);
      writeFileSync(path, "png");
      return path;
    });
    expect(() => buildFeedbackCommand("text", undefined, { ...defaults, attach: files }, cwd)).toThrow("at most 5");
  });
});
