import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PickyAgentSessionSchema } from "../protocol.js";

/**
 * Format of `contracts/session-routing/*.json` (see that directory's README).
 * The Host runner (`src/host/session-routing-scenarios.test.ts`) plays these files
 * against the routing that ships. This test pins only the format, so a typo in a
 * scenario cannot silently turn a step into a no-op.
 */
const daemon = z.string().regex(/^(primary|child:[^\s:]+)$/, "daemon must be `primary` or `child:<sessionId>`");
const sessionId = z.string().min(1);
const nonEmpty = z.string().min(1);

const doStep = z.discriminatedUnion("do", [
  z.object({ do: z.literal("start") }).strict(),
  z.object({
    do: z.literal("snapshot"),
    daemon,
    session: sessionId,
    title: nonEmpty,
    status: PickyAgentSessionSchema.shape.status.optional(),
    revision: z.number().int().positive().optional(),
    epoch: nonEmpty.optional(),
  }).strict(),
  z.object({ do: z.literal("update"), daemon, session: sessionId, title: nonEmpty, revision: z.number().int().positive() }).strict(),
  z.object({ do: z.literal("complete"), daemon, sessions: z.array(sessionId), epoch: nonEmpty.optional() }).strict(),
  z.object({ do: z.literal("completeStale"), daemon, sessions: z.array(sessionId) }).strict(),
  z.object({ do: z.literal("spawnChild"), session: sessionId, cwd: nonEmpty.optional() }).strict(),
  z.object({ do: z.literal("seedChildPickle"), session: sessionId, title: nonEmpty, status: PickyAgentSessionSchema.shape.status.optional(), cwd: nonEmpty.optional() }).strict(),
  z.object({ do: z.literal("releaseChild"), session: sessionId }).strict(),
  z.object({ do: z.literal("childExits"), session: sessionId }).strict(),
  z.object({ do: z.literal("reconnect"), daemon }).strict(),
  z.object({ do: z.literal("restart"), daemon, epoch: nonEmpty }).strict(),
  z.object({ do: z.literal("disconnect"), daemon }).strict(),
  z.object({ do: z.literal("disconnectAll") }).strict(),
]);

const expectStep = z.discriminatedUnion("expect", [
  z.object({
    expect: z.literal("visible"),
    sessions: z.array(sessionId).optional(),
    includes: z.array(sessionId).optional(),
    excludes: z.array(sessionId).optional(),
  }).strict().refine((step) => step.sessions !== undefined || step.includes !== undefined || step.excludes !== undefined, {
    message: "`visible` needs `sessions`, `includes`, or `excludes`",
  }),
  z.object({ expect: z.literal("title"), session: sessionId, title: nonEmpty }).strict(),
  z.object({ expect: z.literal("route"), session: sessionId, to: daemon, spawnsChild: z.boolean().optional() }).strict(),
]);

// A step carries `do` or `expect`; discriminating on whichever key it has keeps the error message specific.
const step = z.custom<Record<string, unknown>>((value) => typeof value === "object" && value !== null && !Array.isArray(value))
  .superRefine((value, ctx) => {
    const hasDo = "do" in value;
    const hasExpect = "expect" in value;
    if (hasDo === hasExpect) {
      ctx.addIssue({ code: "custom", message: "a step has exactly one of `do` or `expect`" });
      return;
    }
    const parsed = (hasDo ? doStep : expectStep).safeParse(value);
    if (!parsed.success) for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
  })
  .transform((value) => (("do" in value ? doStep : expectStep).parse(value)));

const sessionRoutingScenarioSchema = z.object({
  name: nonEmpty,
  description: nonEmpty,
  steps: z.array(step).min(1),
}).strict();

type RoutingStep = z.infer<typeof step>;

function childSessionOf(daemonName: string): string | undefined {
  return daemonName.startsWith("child:") ? daemonName.slice("child:".length) : undefined;
}

/** Child daemons a step refers to, as session ids. */
function referencedChildren(item: RoutingStep): string[] {
  const names: string[] = [];
  if ("daemon" in item) names.push(item.daemon);
  if ("to" in item) names.push(item.to);
  return names.flatMap((name) => childSessionOf(name) ?? []);
}

const root = new URL("../../../contracts/session-routing/", import.meta.url);
const files = readdirSync(root).filter((name) => name.endsWith(".json")).sort();

describe("session routing scenario files", () => {
  it("finds the pinned scenarios", () => {
    // Zero parsed files is not a pass, and a deleted scenario is a dropped regression guard.
    expect(files.length).toBeGreaterThanOrEqual(14);
  });

  for (const file of files) {
    describe(file, () => {
      const scenario = sessionRoutingScenarioSchema.parse(JSON.parse(readFileSync(new URL(file, root), "utf8")));

      it("is named after its file", () => {
        expect(`${scenario.name}.json`).toBe(file);
      });

      it("only refers to child daemons spawned (or seeded on disk) earlier in the scenario", () => {
        const spawned = new Set<string>();
        scenario.steps.forEach((item, index) => {
          for (const child of referencedChildren(item)) {
            expect(spawned.has(child), `step ${index + 1} refers to child:${child} before any spawnChild`).toBe(true);
          }
          if ("do" in item && (item.do === "spawnChild" || item.do === "seedChildPickle")) spawned.add(item.session);
        });
      });
    });
  }
});

describe("session routing scenario format", () => {
  const base = { name: "x", description: "y" };

  it("rejects an unknown `do` value", () => {
    expect(() => sessionRoutingScenarioSchema.parse({ ...base, steps: [{ do: "teleport" }] })).toThrow();
  });

  it("rejects an unknown `expect` value", () => {
    expect(() => sessionRoutingScenarioSchema.parse({ ...base, steps: [{ expect: "glows" }] })).toThrow();
  });

  it("rejects an unknown field on a step and on the scenario", () => {
    expect(() => sessionRoutingScenarioSchema.parse({ ...base, steps: [{ do: "start", daemon: "primary" }] })).toThrow();
    expect(() => sessionRoutingScenarioSchema.parse({ ...base, steps: [{ do: "start" }], extra: true })).toThrow();
  });

  it("rejects a step with both or neither of `do` and `expect`", () => {
    expect(() => sessionRoutingScenarioSchema.parse({ ...base, steps: [{}] })).toThrow();
    expect(() => sessionRoutingScenarioSchema.parse({ ...base, steps: [{ do: "start", expect: "visible", sessions: [] }] })).toThrow();
  });

  it("rejects a daemon that is neither the primary nor a child", () => {
    expect(() => sessionRoutingScenarioSchema.parse({ ...base, steps: [{ do: "reconnect", daemon: "secondary" }] })).toThrow();
  });

  it("accepts a minimal valid scenario", () => {
    expect(sessionRoutingScenarioSchema.parse({ ...base, steps: [{ do: "start" }, { expect: "visible", sessions: [] }] }).steps).toHaveLength(2);
  });
});
