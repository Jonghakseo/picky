/**
 * The request's own clock and the one device it makes (docs/remote-pwa-implementation.md 2.3, "Pairing approval"): a
 * Connect nobody comes for ends as `unclaimed`, not as the Mac's silence; a device that cannot be stored ends the same way;
 * and a late answer changes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAIRING_APPROVAL_CLAIM_MS, PairingApprovals, type PairedDevice, type PairingApprovalEnd } from "./pairing-approval.js";

const DETAILS = { deviceName: "Fold", local: false, browser: "Chrome · Android", clientIp: "100.101.102.103" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function approvals(addDevice: () => Promise<PairedDevice> = async () => ({ device: { id: "d1", name: "Fold" }, token: "tok" })) {
  const ended: PairingApprovalEnd[] = [];
  const add = vi.fn(addDevice);
  const subject = new PairingApprovals({ onEnded: (_request, end) => ended.push(end), addDevice: add }, { ttlMs: 1_000 });
  return { subject, ended, add };
}

describe("a pairing request", () => {
  it("ends as unclaimed when the Mac said yes and no wait came for the device", async () => {
    const { subject, ended, add } = approvals();
    const { ticket, request } = subject.open(DETAILS);
    subject.decide(request.requestId, true);
    await vi.advanceTimersByTimeAsync(PAIRING_APPROVAL_CLAIM_MS + 10);
    expect(ended).toEqual(["unclaimed"]);
    expect(add).not.toHaveBeenCalled();
    expect(await subject.wait(ticket, 10)).toEqual({ state: "unclaimed" });
  });

  it("ends as timedOut when the Mac never answers", async () => {
    const { subject, ended } = approvals();
    subject.open(DETAILS);
    await vi.advanceTimersByTimeAsync(1_010);
    expect(ended).toEqual(["timedOut"]);
  });

  it("ends as unclaimed when the device cannot be stored, and a later wait learns it", async () => {
    const { subject, ended } = approvals(async () => {
      throw new Error("disk full");
    });
    const { ticket, request } = subject.open(DETAILS);
    subject.decide(request.requestId, true);
    expect(await subject.wait(ticket, 10)).toEqual({ state: "unclaimed" });
    expect(ended).toEqual(["unclaimed"]);
    expect(await subject.wait(ticket, 10)).toEqual({ state: "unclaimed" });
  });

  it("ignores a decision for a request that is gone, and forgets a collected one after the claim window", async () => {
    const { subject, add } = approvals();
    const { ticket, request } = subject.open(DETAILS);
    subject.decide(request.requestId, true);
    expect((await subject.wait(ticket, 10)).state).toBe("approved");
    expect(subject.decide(request.requestId, true)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(PAIRING_APPROVAL_CLAIM_MS + 10);
    expect(await subject.wait(ticket, 10)).toEqual({ state: "unknown" });
    expect(add).toHaveBeenCalledTimes(1);
  });
});
