import { afterEach, describe, expect, it, vi } from "vitest";
import { FanoutDeadline } from "./fanout-deadline.js";

describe("FanoutDeadline", () => {
  afterEach(() => vi.useRealTimers());

  it("counts only the time spent reading: a pause keeps what was left of the wait", () => {
    // The deadline measures elapsed time on the monotonic clock, so that clock must advance with the timers.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const onExpire = vi.fn();
    const deadline = new FanoutDeadline(30_000, 600_000, onExpire, false);

    vi.advanceTimersByTime(10_000);
    deadline.pause();
    vi.advanceTimersByTime(100_000);
    expect(onExpire).not.toHaveBeenCalled();

    deadline.resume();
    vi.advanceTimersByTime(19_999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
    deadline.stop();
  });

  it("is not moved by a wall-clock jump", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    const onExpire = vi.fn();
    const deadline = new FanoutDeadline(30_000, 600_000, onExpire, false);

    vi.advanceTimersByTime(10_000);
    vi.setSystemTime(Date.now() + 3_600_000);
    deadline.pause();
    deadline.resume();
    vi.advanceTimersByTime(19_999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
    deadline.stop();
  });
});
