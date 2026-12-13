/**
 * The request's own clock and the one device it makes (docs/remote-pwa-implementation.md 2.3, "Pairing approval"): a
 * Connect nobody comes for ends as `unclaimed`, not as the Mac's silence; a device that cannot be stored ends the same way;
 * and a late answer changes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAIRING_APPROVAL_CLAIM_MS, PairingApprovals, type PairedDevice, type PairingApprovalEnd } from "./pairing-approval.js";

const CODE = "K7QM4XTR";

const DETAILS = { deviceName: "Fold", local: false, browser: "Chrome · Android", clientIp: "100.101.102.103" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function approvals(addDevice: () => Promise<PairedDevice> = async () => ({ device: { id: "d1", name: "Fold" }, token: "tok" })) {
  const ended: PairingApprovalEnd[] = [];
  const lapsed: string[] = [];
  const add = vi.fn(addDevice);
  const subject = new PairingApprovals({
    onEnded: (_request, end) => ended.push(end),
    addDevice: add,
    onLapsed: (_request, paired) => lapsed.push(paired.device.id),
  }, { ttlMs: 1_000 });
  return { subject, ended, add, lapsed };
}

describe("a pairing request", () => {
  it("ends as unclaimed when the Mac said yes and no wait came for the device", async () => {
    const { subject, ended, add } = approvals();
    const { ticket, request } = subject.open(DETAILS, CODE);
    subject.decide(request.requestId, true);
    await vi.advanceTimersByTimeAsync(PAIRING_APPROVAL_CLAIM_MS + 10);
    expect(ended).toEqual(["unclaimed"]);
    expect(add).not.toHaveBeenCalled();
    expect(await subject.wait(ticket, 10)).toEqual({ state: "unclaimed" });
  });

  it("ends as timedOut when the Mac never answers", async () => {
    const { subject, ended } = approvals();
    subject.open(DETAILS, CODE);
    await vi.advanceTimersByTimeAsync(1_010);
    expect(ended).toEqual(["timedOut"]);
  });

  it("ends as unclaimed when the device cannot be stored, and a later wait learns it", async () => {
    const { subject, ended } = approvals(async () => {
      throw new Error("disk full");
    });
    const { ticket, request } = subject.open(DETAILS, CODE);
    subject.decide(request.requestId, true);
    expect(await subject.wait(ticket, 10)).toEqual({ state: "unclaimed" });
    expect(ended).toEqual(["unclaimed"]);
    expect(await subject.wait(ticket, 10)).toEqual({ state: "unclaimed" });
  });

  it("hands the same device out for the request's whole lifetime, then says the answer was lost and checks the device", async () => {
    const { subject, add, lapsed } = approvals();
    const opened = subject.open(DETAILS, CODE);
    const ticket = opened.ticket;
    // A long lifetime: the phone may come back minutes later (a locked screen).
    opened.request.expiresAtMs = Date.now() + 5 * 60_000;
    subject.decide(opened.request.requestId, true);
    expect((await subject.wait(ticket, 10)).state).toBe("approved");
    expect(subject.decide(opened.request.requestId, true)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    const later = await subject.wait(ticket, 10);
    expect(later.state === "approved" ? later.paired.token : undefined).toBe("tok");
    await vi.advanceTimersByTimeAsync(60_000 + PAIRING_APPROVAL_CLAIM_MS);
    expect(await subject.wait(ticket, 10)).toEqual({ state: "lapsed" });
    expect(lapsed).toEqual(["d1"]);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("knows the spent code of the open request again, and only that one", () => {
    const { subject } = approvals();
    const { request } = subject.open(DETAILS, CODE);
    expect(subject.contest("ABCD2345")).toBeUndefined();
    expect(subject.contest(CODE)).toEqual({ request: expect.objectContaining({ requestId: request.requestId, contested: true }), undecided: true });
    subject.decide(request.requestId, false);
    expect(subject.contest(CODE)).toBeUndefined();
  });

  it("keeps a collected request collectable after a new code, and its lifetime still checks the device", async () => {
    const { subject, add, lapsed, ended } = approvals();
    const first = subject.open(DETAILS, CODE);
    first.request.expiresAtMs = Date.now() + 5 * 60_000;
    subject.decide(first.request.requestId, true);
    expect((await subject.wait(first.ticket, 10)).state).toBe("approved");
    // The phone never got the answer. Minutes later the person asks the Mac for a new code, and a request on it ends.
    await vi.advanceTimersByTimeAsync(4 * 60_000 + 30_000);
    const second = subject.open(DETAILS, "R2DW9PLK");
    subject.decide(second.request.requestId, false);
    const again = await subject.wait(first.ticket, 10);
    expect(again.state === "approved" ? again.paired.token : undefined).toBe("tok");
    await vi.advanceTimersByTimeAsync(30_000 + 10);
    expect(lapsed).toEqual(["d1"]);
    expect(await subject.wait(first.ticket, 10)).toEqual({ state: "lapsed" });
    // The lapse did not overwrite the newer request's result, nor make a second device.
    expect(await subject.wait(second.ticket, 10)).toEqual({ state: "rejected" });
    expect(ended).toEqual(["rejected"]);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("leaves no timer behind once disposed, a collected request set aside included", async () => {
    const { subject, lapsed } = approvals();
    const first = subject.open(DETAILS, CODE);
    subject.decide(first.request.requestId, true);
    await subject.wait(first.ticket, 10);
    subject.open(DETAILS, "R2DW9PLK");
    subject.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(lapsed).toEqual([]);
  });
});
