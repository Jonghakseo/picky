import { describe, expect, it } from "vitest";
import { submissionTextWithAttachments } from "../gateway/submission-text.js";
import { attachedImageDisplayText, attachedImagePaths } from "./attached-image-paths.js";

describe("image paths a composer attached to a message", () => {
  it("reads back the images a send appended, and leaves the words", () => {
    const sent = submissionTextWithAttachments("compare these", ["/tmp/a.png", "/Users/me/Screen Shot 1.JPG"]);
    expect(attachedImagePaths(sent)).toEqual({ imagePaths: ["/tmp/a.png", "/Users/me/Screen Shot 1.JPG"], remainingText: "compare these" });
  });

  it("reads the images that lead a message starting with `!`", () => {
    const sent = submissionTextWithAttachments("!ls", ["/tmp/a.png", "/tmp/b.webp"]);
    expect(sent.startsWith("/tmp/a.png")).toBe(true);
    expect(attachedImagePaths(sent)).toEqual({ imagePaths: ["/tmp/a.png", "/tmp/b.webp"], remainingText: "!ls" });
  });

  it("reads a path that ends a line with a carriage return", () => {
    expect(attachedImagePaths("words\r\n/tmp/a.png\r")).toEqual({ imagePaths: ["/tmp/a.png"], remainingText: "words" });
  });

  it("reads the images attached before and after a pasted picky:// link, and keeps the link in the words", () => {
    const sent = submissionTextWithAttachments("about this", ["/tmp/a.png", "picky://meeting/m-1", "/tmp/b.png"]);
    expect(attachedImagePaths(sent)).toEqual({ imagePaths: ["/tmp/a.png", "/tmp/b.png"], remainingText: "about this\npicky://meeting/m-1" });
    expect(attachedImagePaths(submissionTextWithAttachments("!ls", ["/tmp/a.png", "picky://meeting/m-1"])).imagePaths).toEqual(["/tmp/a.png"]);
  });

  it("keeps attached files that are not images in the words", () => {
    const sent = submissionTextWithAttachments("read both", ["/tmp/spec.pdf", "/tmp/a.png"]);
    expect(attachedImagePaths(sent)).toEqual({ imagePaths: ["/tmp/a.png"], remainingText: "read both\n/tmp/spec.pdf" });
  });

  it("names the files of a message that is images only", () => {
    const attached = attachedImagePaths(submissionTextWithAttachments("", ["/tmp/a.png", "~/Desktop/b.heic"]));
    expect(attached).toEqual({ imagePaths: ["/tmp/a.png", "~/Desktop/b.heic"], remainingText: "" });
    expect(attachedImageDisplayText(attached)).toBe("a.png, b.heic");
  });

  it("leaves a message without attached images as it is", () => {
    const commands = ["/compact", "/review /tmp/shot.png", "/skill:describe ~/Desktop/a.png", "first\n/review /tmp/shot.png"];
    for (const text of ["plain words", ...commands, "see /tmp/a.png for details", "/tmp/a.png\nthen words", "words\n\n", "/tmp/.png", ""]) {
      expect(attachedImagePaths(text)).toEqual({ imagePaths: [], remainingText: text });
    }
  });
});
