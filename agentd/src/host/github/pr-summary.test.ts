import { expect, it } from "vitest";
import { newFollowedRecord } from "./follow-store.js";
import { NO_COUNTS } from "./pr-activity-policy.js";
import { buildSummary } from "./pr-summary.js";
import type { PullRequestStatus } from "./pr-types.js";

// parity: P23-221
it("names new activity by its most important kind, whatever else came with it", () => {
  const order = [["reviews", "review"], ["ciFailures", "ci"], ["conflicts", "conflict"], ["comments", "comment"], ["approvals", "approval"], ["ciPasses", "ciPassed"]] as const;
  const status = { repo: "o/r", number: 1, state: "open", ci: {}, threads: {}, reviewers: [], requestedReviewers: [], repository: { mergeMethods: [] } } as unknown as PullRequestStatus;
  const kinds = order.map((_, from) => {
    // Everything from this kind down to the least important one.
    const counts = { ...NO_COUNTS, ...Object.fromEntries(order.slice(from).map(([count]) => [count, 1])) };
    const record = { ...newFollowedRecord({ repo: "o/r", number: 1, sessionId: "s", origin: "auto", nowMs: 0 } as never), activity: { counts, sent: NO_COUNTS, actors: ["kim"], firstAtMs: 0, atMs: 0, handling: "none" as const } };
    return buildSummary(record, { id: "ask", name: "Ask" }, status, 0, true).activity?.kind;
  });
  expect(kinds).toEqual(order.map(([, kind]) => kind));
});
