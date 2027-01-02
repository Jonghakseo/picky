import { describe, expect, it } from "vitest";
import { waitingImages } from "./waiting-images";

describe("images of a waiting message", () => {
  const screenContext = { screenshots: [{ path: "/tmp/screen-1.jpg" }, { path: "/tmp/screen-2.jpg" }] };

  it("has none for plain words", () => {
    expect(waitingImages("결과를 표로 정리해 줘")).toEqual({ text: "결과를 표로 정리해 줘", attachedPaths: [], count: 0 });
  });

  it("counts screenshots and attached image files together, and shows the words without the paths", () => {
    expect(waitingImages("이거 봐 줘\n/tmp/a.png", { screenContext, attachedImagesCount: 2 })).toEqual({
      text: "이거 봐 줘",
      screenContext,
      attachedPaths: ["/tmp/a.png"],
      count: 3,
    });
  });

  it("keeps the count of a message queued before rows carried their screenshots", () => {
    expect(waitingImages("old entry", { attachedImagesCount: 2 })).toEqual({ text: "old entry", attachedPaths: [], count: 2 });
  });

  it("names the files of a message that is images only", () => {
    expect(waitingImages("/tmp/a.png\n/tmp/b.png")).toMatchObject({ text: "a.png, b.png", count: 2 });
  });
});
