import { describe, expect, it } from "vitest";

import {
  FAST_MODE_ACK_KEY,
  fastModeToggleDecision,
  filterModels,
  pastedImageFiles,
  pastedImageName,
  readFastModeAcknowledged,
  rememberFastModeAcknowledged,
} from "./composer-extras";

const models = [
  { provider: "anthropic", modelId: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6" },
  { provider: "openai", modelId: "gpt-5-codex", displayName: "GPT-5 Codex" },
  { provider: "openai", modelId: "gpt-5-mini", displayName: "GPT-5 mini" },
];

describe("model search", () => {
  // parity: P03-125
  it("matches the display name or the provider/model id, ignoring case and surrounding space", () => {
    expect(filterModels(models, "  sonnet ").map((model) => model.modelId)).toEqual(["claude-sonnet-4-6"]);
    expect(filterModels(models, "OPENAI/gpt").map((model) => model.modelId)).toEqual(["gpt-5-codex", "gpt-5-mini"]);
    expect(filterModels(models, "nothing like it")).toEqual([]);
  });

  it("keeps the whole list for a blank query", () => {
    expect(filterModels(models, "   ")).toHaveLength(3);
  });
});

describe("Fast mode cost notice", () => {
  // parity: P03-133
  it("asks only before the first time it is turned on", () => {
    expect(fastModeToggleDecision({ currentlyOn: false, acknowledged: false })).toBe("confirm");
    expect(fastModeToggleDecision({ currentlyOn: false, acknowledged: true })).toBe("apply");
    expect(fastModeToggleDecision({ currentlyOn: true, acknowledged: false })).toBe("apply");
  });

  it("remembers the acknowledgement across visits and survives storage that refuses", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
    expect(readFastModeAcknowledged(storage)).toBe(false);
    rememberFastModeAcknowledged(storage);
    expect(values.get(FAST_MODE_ACK_KEY)).toBe("1");
    expect(readFastModeAcknowledged(storage)).toBe(true);

    const refusing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(readFastModeAcknowledged(refusing)).toBe(false);
    expect(() => rememberFastModeAcknowledged(refusing)).not.toThrow();
    expect(readFastModeAcknowledged(undefined)).toBe(false);
  });
});

describe("pasted images", () => {
  const entry = (kind: string, type: string, file: File | null) => ({ kind, type, getAsFile: () => file });

  it("takes image files from the clipboard and leaves text and other files to the browser", () => {
    const png = new File(["x"], "image.png", { type: "image/png" });
    const pdf = new File(["x"], "paper.pdf", { type: "application/pdf" });
    expect(pastedImageFiles([entry("string", "text/plain", null), entry("file", "image/png", png), entry("file", "application/pdf", pdf)])).toEqual([png]);
    expect(pastedImageFiles([entry("string", "text/plain", null)])).toEqual([]);
    expect(pastedImageFiles(undefined)).toEqual([]);
  });

  it("names each pasted image with the time and a position, so two pastes do not look alike", () => {
    const png = new File(["x"], "image.png", { type: "image/png" });
    const jpeg = new File(["x"], "image.jpeg", { type: "image/jpeg" });
    const at = new Date(2026, 10, 9, 8, 7, 6);
    expect(pastedImageName(png, at, 0)).toBe("pasted-20261109-080706.png");
    expect(pastedImageName(jpeg, at, 1)).toBe("pasted-20261109-080706-2.jpg");
  });
});
