import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { PickyAgentSession } from "@src/protocol";
import { setLocale } from "@ui/room/i18n";
import { derivePresence, presenceTitle } from "@ui/room/policy/presence";
import { startPresenceClock } from "./presence-clock";

function installCatalogStrings(): void {
  const catalog = JSON.parse(readFileSync(new URL("../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as {
    strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }>;
  };
  const ko: Record<string, string> = {};
  for (const key of ["hud.presence.retrying", "hud.presence.retryingIn"]) {
    const value = catalog.strings[key]?.localizations.ko?.stringUnit.value;
    if (value) ko[key] = value;
  }
  (globalThis as { __STRINGS__?: unknown }).__STRINGS__ = { ko, en: {} };
}

const session = { status: "running", updatedAt: "2026-10-05T06:00:00.000Z", tools: [] } as unknown as PickyAgentSession;
const retry = { attempt: 2, maxAttempts: 5, errorMessage: "overloaded" };

describe("presence clock", () => {
  beforeAll(() => {
    installCatalogStrings();
    setLocale("ko");
  });
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("changes the retry countdown on the second it turns, and goes back to retrying right at retryAt", () => {
    const opened = Date.parse("2026-10-05T06:00:00.000Z");
    vi.setSystemTime(opened);
    // The retry message said 2.4 seconds: the line shows 3 seconds until 400ms have gone by.
    const retryAt = opened + 2_400;
    let shown = presenceTitle(derivePresence(session, opened, { ...retry, retryAt })!);
    const stop = startPresenceClock((now) => {
      shown = presenceTitle(derivePresence(session, now, { ...retry, retryAt })!);
    }, retryAt);

    expect(shown).toBe("3초 뒤 다시 시도 2/5");
    vi.advanceTimersByTime(399);
    expect(shown).toBe("3초 뒤 다시 시도 2/5");
    vi.advanceTimersByTime(1);
    expect(shown).toBe("2초 뒤 다시 시도 2/5");
    vi.advanceTimersByTime(999);
    expect(shown).toBe("2초 뒤 다시 시도 2/5");
    vi.advanceTimersByTime(1);
    expect(shown).toBe("1초 뒤 다시 시도 2/5");
    vi.advanceTimersByTime(999);
    expect(shown).toBe("1초 뒤 다시 시도 2/5");
    vi.advanceTimersByTime(1);
    expect(shown).toBe("다시 시도하는 중 2/5");
    stop();
  });

  it("ticks once a second when nothing counts down, and stops when told to", () => {
    vi.setSystemTime(Date.parse("2026-10-05T06:00:00.300Z"));
    const ticks: number[] = [];
    const stop = startPresenceClock((now) => ticks.push(now));
    vi.advanceTimersByTime(2_000);
    expect(ticks).toEqual([Date.parse("2026-10-05T06:00:01.300Z"), Date.parse("2026-10-05T06:00:02.300Z")]);
    stop();
    vi.advanceTimersByTime(5_000);
    expect(ticks).toHaveLength(2);
  });
});
