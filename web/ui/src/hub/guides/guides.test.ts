/** The guide catalog (`PickyHubGuideCatalogTests`). */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import { coverOf, guideSections, localized, readGuides } from "./catalog";

const resources = new URL("../../../../../Picky/Resources/", import.meta.url);
const step = { media: { en: "a-en.png", ko: "a-ko.png" }, caption: { en: "Caption", ko: "\uc124\uba85" } };
const entry = (id: string, publishedOn: string, part: object = {}) => ({ id, kind: "update", title: { en: `Title ${id}`, ko: `\uc81c\ubaa9 ${id}` }, summary: { en: "s", ko: "s" }, publishedOn, steps: [step], ...part });
const read = (...entries: object[]) => readGuides(JSON.stringify(entries));

describe("the guide catalog", () => {
  // parity: P12-237, P11-256
  it("puts updates first, the newest on top, then guides by level in their own order", () => {
    const guide = (id: string, level?: string, date = "2026-01-01") => entry(id, date, { kind: "guide", ...(level ? { level } : {}) });
    const guides = read(guide("adv", "advanced"), guide("start-b", "starter", "2026-09-01"), entry("old", "2026-02-01"), guide("start-a", "starter"), guide("mid", "intermediate"), entry("new-b", "2026-03-01"), entry("new-a", "2026-03-01"), guide("basic", "beginner"), guide("no-level", undefined, "2026-12-01"), entry("leveled", "2026-01-15", { level: "starter" }));
    expect(guides.map(({ id }) => id)).toEqual(["new-a", "new-b", "old", "leveled", "start-b", "start-a", "basic", "mid", "adv", "no-level"]);
    expect(guideSections(guides).map(({ id, titleKey, guides: own }) => [id, titleKey !== undefined, own.length])).toEqual([["updates", true, 4], ["starter", true, 2], ["beginner", true, 1], ["intermediate", true, 1], ["advanced", true, 1], ["guides", false, 1]]);
  });

  // parity: P12-237
  it("gives an empty page for data it cannot read, and leaves out guides without a step", () => {
    expect([readGuides("not json"), readGuides("{}"), read({ id: "x" }), read(entry("empty", "2026-08-20", { steps: [] }))]).toEqual([[], [], [], []]);
  });

  // parity: P12-241
  it("follows the app's language with its words and its pictures", () => {
    const [guide] = read(entry("a", "2026-01-01"));
    setLocale("ko");
    expect([localized(guide!.title), coverOf(guide!)]).toEqual(["\uc81c\ubaa9 a", "a-ko.png"]);
    setLocale("en");
    expect([localized(guide!.title), coverOf(guide!)]).toEqual(["Title a", "a-en.png"]);
  });

  // parity: P12-241
  it("reads the whole catalog that ships, with a picture for each step in both languages", () => {
    const json = readFileSync(new URL("hub-guides.json", resources), "utf8");
    const guides = readGuides(json);
    expect(guides.length).toBe(JSON.parse(json).length);
    const names = guides.flatMap(({ steps }) => steps.flatMap(({ media }) => [media.en, media.ko]));
    expect(names.filter((name) => !existsSync(new URL(`HubGuides/${name}`, resources)))).toEqual([]);
  });
});
