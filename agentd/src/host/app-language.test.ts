import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hostTextLanguage } from "./app-language.js";
import { completionInboxPost } from "./completion-inbox.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function support(settings?: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "picky-host-language-"));
  dirs.push(dir);
  if (settings) {
    mkdirSync(join(dir, "Settings"), { recursive: true });
    writeFileSync(join(dir, "Settings", "settings.json"), JSON.stringify(settings));
  }
  return dir;
}

describe("the language a background Host writes in", () => {
  it("follows the app's own choice, then the system's first language the app has, then English", () => {
    expect(hostTextLanguage(support({ appLanguage: "ko" }), () => ["en-US"])).toBe("ko");
    expect(hostTextLanguage(support({ appLanguage: "en" }), () => ["ko-KR"])).toBe("en");
    expect(hostTextLanguage(support({ appLanguage: "system" }), () => ["ja-JP", "ko-KR", "en-US"])).toBe("ko");
    expect(hostTextLanguage(support(), () => ["ko_KR"])).toBe("ko");
    expect(hostTextLanguage(support(), () => ["ja-JP"])).toBe("en");
  });

  it("writes a kept completion in that language", () => {
    const notice = { completionId: "s1:4", sessionId: "s1", title: "결제 모듈 리팩터", status: "completed" as const, summary: "Done." };
    expect(completionInboxPost(notice, "ko")).toMatchObject({ title: "결제 모듈 리팩터 끝났어요", body: "Picky 앱이 꺼져 있는 동안 끝났어요.\n\nDone.", key: "pickle-completion:s1:4" });
    expect(completionInboxPost({ ...notice, title: "Release notes" }, "en")).toMatchObject({ title: "Release notes finished", body: "Finished while the Picky app was closed.\n\nDone." });
  });
});
