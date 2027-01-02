import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BrowserMetadataSchema, CommandEnvelopeSchema, EventEnvelopeSchema, EventEnvelopeVariantSchema, PickyAgentSessionSchema, PickySessionMetaPatchSchema, PickySessionProjectionMutationSchema, PickySessionProjectionMutationVariantSchema, PickyAnnotationOverlayAnnotationSchema, PROTOCOL_VERSION } from "./protocol.js";
import { resolveClientProfile } from "./domain/client-profile.js";
import { mutationNames, persistedSessionFieldOwnership } from "./domain/session-projection-ownership.js";

const contractsRoot = join(process.cwd(), "..", "contracts", "protocol");
// The Host's link to the primary for meeting notes; the app never sends or decodes these, so Swift's fixture decoding
// (`contracts/protocol`) must not see them. The daemon schema still has to match them exactly.
const meetingNotesRoot = join(process.cwd(), "..", "contracts", "meeting-notes");

function daemonFixtures(suffix: string): { name: string; path: string }[] {
  return [contractsRoot, meetingNotesRoot].flatMap((root) =>
    readdirSync(root)
      .filter((file) => file.endsWith(suffix))
      .map((name) => ({ name, path: join(root, name) })),
  );
}

type Fixture = Record<string, unknown>;

function commandVariantSchema(fixture: Fixture) {
  const commandVariants = unwrapSchema(CommandEnvelopeSchema);
  if (!(commandVariants instanceof z.ZodDiscriminatedUnion)) {
    throw new Error("Command envelope must remain a discriminated union");
  }
  const schema = (commandVariants.options as z.ZodObject[]).find((option) => (
    option.shape.type instanceof z.ZodLiteral && option.shape.type.value === fixture.type
  ));
  if (!schema) throw new Error(`No command schema for fixture type ${String(fixture.type)}`);
  return schema;
}

function eventVariantSchema(fixture: Fixture) {
  const schema = EventEnvelopeVariantSchema.options.find((option) => option.shape.type.value === fixture.type);
  if (!schema) throw new Error(`No event schema for fixture type ${String(fixture.type)}`);
  return schema;
}

function unwrapSchema(schema: z.ZodType): z.ZodType {
  while (true) {
    if (
      schema instanceof z.ZodOptional
      || schema instanceof z.ZodNullable
      || schema instanceof z.ZodDefault
    ) {
      schema = schema.def.innerType as z.ZodType;
      continue;
    }
    // zod 4 keeps refinements on the schema itself; only preprocess and
    // transform wrap it, as a pipe whose non-transform side holds the shape.
    if (schema instanceof z.ZodPipe) {
      schema = (schema.def.out instanceof z.ZodTransform ? schema.def.in : schema.def.out) as z.ZodType;
      continue;
    }
    return schema;
  }
}

function unknownFixtureKeys(schema: z.ZodType, fixture: unknown, path = ""): string[] {
  schema = unwrapSchema(schema);

  if (schema instanceof z.ZodRecord) return [];

  if (schema instanceof z.ZodArray) {
    if (!Array.isArray(fixture)) return [];
    return fixture.flatMap((item, index) => unknownFixtureKeys(schema.element as z.ZodType, item, `${path}[${index}]`));
  }

  if (!(schema instanceof z.ZodObject) || !fixture || typeof fixture !== "object" || Array.isArray(fixture)) return [];

  return Object.entries(fixture).flatMap(([key, value]) => {
    const keyPath = path ? `${path}.${key}` : key;
    const childSchema = schema.shape[key];
    return childSchema ? unknownFixtureKeys(childSchema, value, keyPath) : [keyPath];
  });
}

function pointerOverlayEvent(extraRequestFields: Record<string, unknown> = {}) {
  return {
    id: "event-pointer-legacy",
    protocolVersion: PROTOCOL_VERSION,
    timestamp: "2026-07-19T00:00:00.000Z",
    type: "pointerOverlayRequested",
    request: {
      id: "pointer-legacy",
      x: 640,
      y: 360,
      screenBounds: { x: 0, y: 0, width: 1728, height: 1117 },
      screenshotSize: { width: 1280, height: 827 },
      ...extraRequestFields,
    },
  };
}

function annotationOverlayEvent(annotation: Record<string, unknown>) {
  return {
    id: "event-annotation-legacy",
    protocolVersion: PROTOCOL_VERSION,
    timestamp: "2026-07-19T00:00:00.000Z",
    type: "annotationOverlayRequested",
    request: {
      id: "annotation-legacy",
      mode: "replace",
      annotations: [annotation],
    },
  };
}

function contextFixture() {
  return {
    id: "context-fixture",
    source: "text" as const,
    capturedAt: "2026-05-02T00:00:00.000Z",
    transcript: "Pin this completed Pi session",
    screenshots: [],
    inkMarks: [],
    warnings: [],
  };
}

const projectionTransactionEvent = (id: string, mutations: unknown[]) => ({
  id,
  protocolVersion: PROTOCOL_VERSION,
  timestamp: "2026-08-24T00:00:00.000Z",
  type: "sessionProjectionTransaction",
  sessionId: "session-001",
  epoch: "epoch-001",
  baseRevision: 0,
  revision: 1,
  mutations,
});

describe("protocol contract fixtures", () => {
  it("requires a bounded caller identity for whoami and preserves it for self rename", () => {
    const callerContext = { bindingId: "binding-1", sessionId: "pickle-1", piSessionId: "pi-1", generation: 3 };
    const command = { id: "whoami-1", protocolVersion: PROTOCOL_VERSION, type: "whoami", callerContext };
    expect(CommandEnvelopeSchema.parse(command)).toMatchObject({ callerContext });
    expect(CommandEnvelopeSchema.safeParse({ ...command, callerContext: undefined }).success).toBe(false);
    expect(CommandEnvelopeSchema.safeParse({ ...command, callerContext: { ...callerContext, generation: -1 } }).success).toBe(false);
    expect(CommandEnvelopeSchema.safeParse({ ...command, callerContext: { ...callerContext, bindingId: "x".repeat(129) } }).success).toBe(false);
    expect(CommandEnvelopeSchema.parse({ ...command, type: "renamePickle", sessionId: "pickle-1", title: "Name" })).toMatchObject({ callerContext });
  });

  it("normalizes rename names without accepting control characters or truncating Unicode", () => {
    for (const type of ["renamePickle", "renameSession"]) {
      const command = { id: "rename-1", protocolVersion: PROTOCOL_VERSION, type, sessionId: "pickle-1", title: "  New name  " };
      expect(CommandEnvelopeSchema.parse(command)).toMatchObject({ title: "New name" });
      expect(CommandEnvelopeSchema.parse({ ...command, title: "🥒".repeat(200) })).toMatchObject({ title: "🥒".repeat(200) });
      for (const title of ["", "  ", "name\n", "\tname", "x".repeat(201), "bad\u001bname", "line\u2028name"]) {
        expect(CommandEnvelopeSchema.safeParse({ ...command, title }).success, `${type}: ${JSON.stringify(title)}`).toBe(false);
      }
    }
  });

  it.each(["prepare", "execute"])("decodes %s archive quiescence and legacy absence", (action) => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, `async-task-archive-${action}-quiescent.command.json`), "utf8"));
    expect(CommandEnvelopeSchema.parse(fixture)).toMatchObject({ command: { requireQuiescence: true } });
    const legacy = { ...fixture, command: { ...fixture.command } };
    delete legacy.command.requireQuiescence;
    const decoded = CommandEnvelopeSchema.parse(legacy);
    expect(decoded.type).toBe("asyncTaskCommand");
    if (decoded.type !== "asyncTaskCommand") throw new Error("Unexpected command type");
    expect(decoded.command).not.toHaveProperty("requireQuiescence");
    expect(CommandEnvelopeSchema.parse({ ...fixture, command: { ...fixture.command, requireQuiescence: false } })).toMatchObject({ command: { requireQuiescence: false } });
    expect(() => CommandEnvelopeSchema.parse({ ...fixture, command: { ...fixture.command, requireQuiescence: "true" } })).toThrow();
  });

  for (const { name, path } of daemonFixtures(".request.json")) {
    it(`parses command fixture ${name}`, () => {
      const fixture = JSON.parse(readFileSync(path, "utf8"));
      expect(() => CommandEnvelopeSchema.parse(fixture)).not.toThrow();
    });
  }

  for (const { name, path } of daemonFixtures(".event.json")) {
    it(`parses event fixture ${name}`, () => {
      const fixture = JSON.parse(readFileSync(path, "utf8"));
      expect(() => EventEnvelopeSchema.parse(fixture)).not.toThrow();
    });
  }

  it("decodes queued display text and attached image evidence, and tolerates their absence", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "session-projection-transaction.event.json"), "utf8"));
    const decoded = EventEnvelopeSchema.parse(fixture);
    if (decoded.type !== "sessionProjectionTransaction") throw new Error("Unexpected event type");
    const queueSet = decoded.mutations.find((mutation) => mutation.type === "queueSet");
    if (queueSet?.type !== "queueSet") throw new Error("Missing queueSet mutation");

    expect(queueSet.queuedSteers[0]).toMatchObject({ displayText: "Prioritize tests", attachedImagesCount: 2 });
    expect(queueSet.queuedSteers[0]?.text).toContain("# Picky steering message");
    expect(queueSet.queuedFollowUps[0]).toMatchObject({ text: "Summarize after completion" });
    expect(queueSet.queuedFollowUps[0]?.attachedImagesCount).toBeUndefined();
    expect(queueSet.queuedFollowUps[0]?.displayText).toBeUndefined();
    // The screenshots a queued entry will send ride along for its waiting row; an entry from before that has none.
    expect(queueSet.queuedSteers[0]?.screenContext?.screenshots.map((shot) => shot.path)).toEqual(["/tmp/picky-queued-1.jpg", "/tmp/picky-queued-2.jpg"]);
    expect(queueSet.queuedFollowUps[0]?.screenContext).toBeUndefined();
  });

  it("keeps the screen context sent with a user message and drops a malformed one", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "session-projection-message-screen-context.event.json"), "utf8"));
    const decoded = EventEnvelopeSchema.parse(fixture);
    if (decoded.type !== "sessionProjectionTransaction") throw new Error("Unexpected event type");
    const append = decoded.mutations[0];
    if (append?.type !== "messageAppend") throw new Error("Missing messageAppend mutation");
    expect(append.message.screenContext?.screenshots.map((shot) => shot.path)).toEqual([
      "/tmp/Picky/Screenshots/ctx-001/shot-1.jpg",
      "/tmp/Picky/Screenshots/ctx-001/shot-2.jpg",
    ]);

    // A newer or broken value must not cost the whole message after a downgrade.
    const broken = structuredClone(fixture);
    broken.mutations[0].message.screenContext = { screenshots: [] };
    const tolerated = EventEnvelopeSchema.parse(broken);
    if (tolerated.type !== "sessionProjectionTransaction" || tolerated.mutations[0]?.type !== "messageAppend") throw new Error("Unexpected shape");
    expect(tolerated.mutations[0].message.text).toBe("Check the highlighted sentence on this screen");
    expect(tolerated.mutations[0].message.screenContext).toBeUndefined();
  });

  it("keeps the pull request note's code and values, and drops a code whose values are missing or malformed", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "session-projection-message-github-presentation.event.json"), "utf8"));
    const messageOf = (value: unknown) => {
      const decoded = EventEnvelopeSchema.parse(value);
      if (decoded.type !== "sessionProjectionTransaction" || decoded.mutations[0]?.type !== "messageAppend") throw new Error("Unexpected shape");
      return decoded.mutations[0].message;
    };
    expect(messageOf(fixture).presentation).toEqual({ code: "githubPullRequestMerged", params: { number: 6296, method: "squash", remoteBranchDeleted: true } });

    for (const params of [{ method: "squash" }, { number: "6296", method: "squash" }, { number: 6296, method: "fast-forward" }]) {
      const broken = structuredClone(fixture);
      broken.mutations[0].message.presentation = { code: "githubPullRequestMerged", params };
      const message = messageOf(broken);
      expect(message.text).toContain("The user merged PR #6296");
      expect(message.presentation).toBeUndefined();
    }
  });

  it("keeps the inbox item a user message was written about and drops a malformed one", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "session-projection-message-inbox-item.event.json"), "utf8"));
    const decoded = EventEnvelopeSchema.parse(fixture);
    if (decoded.type !== "sessionProjectionTransaction") throw new Error("Unexpected event type");
    const append = decoded.mutations[0];
    if (append?.type !== "messageAppend") throw new Error("Missing messageAppend mutation");
    expect(append.message.inboxItem).toEqual({ id: "inbox-item-001", title: "Weekly release: follow up on the rollout" });

    const broken = structuredClone(fixture);
    broken.mutations[0].message.inboxItem = { id: "", title: 7 };
    const tolerated = EventEnvelopeSchema.parse(broken);
    if (tolerated.type !== "sessionProjectionTransaction" || tolerated.mutations[0]?.type !== "messageAppend") throw new Error("Unexpected shape");
    expect(tolerated.mutations[0].message.text).toBe("Can you follow up on this?");
    expect(tolerated.mutations[0].message.inboxItem).toBeUndefined();
  });

  it("keeps the message a user message replied to and drops a malformed one", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "session-projection-message-reply-to.event.json"), "utf8"));
    const decoded = EventEnvelopeSchema.parse(fixture);
    if (decoded.type !== "sessionProjectionTransaction" || decoded.mutations[0]?.type !== "messageAppend") throw new Error("Unexpected shape");
    expect(decoded.mutations[0].message.replyTo).toEqual({ role: "assistant", excerpt: "Deploy on Friday, after the release notes are merged.", partial: true });

    const broken = structuredClone(fixture);
    broken.mutations[0].message.replyTo = { role: "system", excerpt: 7 };
    const tolerated = EventEnvelopeSchema.parse(broken);
    if (tolerated.type !== "sessionProjectionTransaction" || tolerated.mutations[0]?.type !== "messageAppend") throw new Error("Unexpected shape");
    expect(tolerated.mutations[0].message.text).toBe("Why Friday?");
    expect(tolerated.mutations[0].message.replyTo).toBeUndefined();

    const command = CommandEnvelopeSchema.parse(JSON.parse(readFileSync(join(contractsRoot, "follow-up-reply.request.json"), "utf8")));
    if (command.type !== "followUp") throw new Error("Unexpected command");
    expect(command.context?.replyTo?.excerpt).toBe("Deploy on Friday, after the release notes are merged.");
  });

  it("keeps the pull request activity a hand-off message carried and drops a malformed one", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "session-projection-message-github-activity.event.json"), "utf8"));
    const decoded = EventEnvelopeSchema.parse(fixture);
    if (decoded.type !== "sessionProjectionTransaction") throw new Error("Unexpected event type");
    const append = decoded.mutations[0];
    if (append?.type !== "messageAppend") throw new Error("Missing messageAppend mutation");
    expect(append.message.githubActivity).toEqual({ repo: "orbitlab/picky", number: 6296, url: "https://github.com/orbitlab/picky/pull/6296", trigger: "autoManage", reviews: 2, ciFailed: { job: "lint" }, approvedBy: ["reviewer-two"], ciPassed: true });

    const broken = structuredClone(fixture);
    broken.mutations[0].message.githubActivity = { repo: "", number: "six", trigger: "robot" };
    const tolerated = EventEnvelopeSchema.parse(broken);
    if (tolerated.type !== "sessionProjectionTransaction" || tolerated.mutations[0]?.type !== "messageAppend") throw new Error("Unexpected shape");
    expect(tolerated.mutations[0].message.text).toContain("new activity on pull request");
    expect(tolerated.mutations[0].message.githubActivity).toBeUndefined();
  });

  it("keeps the hello fixture protocol and supported versions current", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "hello.event.json"), "utf8"));
    expect(fixture.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(fixture.supportedProtocolVersions).toEqual([PROTOCOL_VERSION]);
  });

  it("parses Hub statistics commands and their Swift-compatible result event", () => {
    expect(CommandEnvelopeSchema.parse({
      id: "cmd-hub-statistics",
      protocolVersion: PROTOCOL_VERSION,
      type: "getHubStatistics",
    })).toMatchObject({ type: "getHubStatistics" });
    expect(CommandEnvelopeSchema.parse({
      id: "cmd-hub-statistics-reset",
      protocolVersion: PROTOCOL_VERSION,
      type: "resetHubStatistics",
    })).toMatchObject({ type: "resetHubStatistics" });
    expect(CommandEnvelopeSchema.parse({
      id: "cmd-hub-statistics-configure",
      protocolVersion: PROTOCOL_VERSION,
      type: "configureHubStatistics",
      classificationEnabled: true,
    })).toMatchObject({ type: "configureHubStatistics", classificationEnabled: true });
    expect(EventEnvelopeSchema.parse({
      id: "event-hub-statistics",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-09-07T06:00:00.000Z",
      type: "hubStatisticsResult",
      commandId: "cmd-hub-statistics",
      ok: true,
      errorMessage: null,
      snapshot: {
        generatedAt: "2026-09-07T06:00:00.000Z",
        records: [{
          id: "pickle-1", title: "Fix it", project: "picky", cwd: "/work/picky",
          createdAt: "2026-09-01T00:00:00.000Z", lastActivityAt: "2026-09-02T00:00:00.000Z",
          followUpCount: 1, delegationCount: 2, reviewCount: 3, category: "fix",
        }],
        usageSamples: [{ day: "2026-09-02", provider: "anthropic", model: "claude", project: "picky", owner: "cron", inputTokens: 1, outputTokens: 2, cacheTokens: 3 }],
        recentUsageSamples: [{
          hourStart: "2026-09-07T05:00:00.000Z", provider: "anthropic", model: "claude", owner: "memoryCleanup",
          inputTokens: 1, outputTokens: 2, cacheTokens: 3, cacheReadTokens: 1, cacheWriteTokens: 2,
        }],
        pendingClassificationCount: 0,
      },
    })).toMatchObject({
      type: "hubStatisticsResult",
      snapshot: {
        records: [{ category: "fix" }],
        usageSamples: [{ owner: "cron" }],
        recentUsageSamples: [{ hourStart: "2026-09-07T05:00:00.000Z", owner: "memoryCleanup" }],
        classificationEnabled: false,
      },
    });
  });

  it("parses main activity and extension UI protocol variants", () => {
    expect(CommandEnvelopeSchema.parse({
      id: "cmd-main-ui-answer",
      protocolVersion: PROTOCOL_VERSION,
      type: "answerMainExtensionUi",
      requestId: "main-ui-1",
      value: { choice: "continue" },
    })).toMatchObject({ type: "answerMainExtensionUi", requestId: "main-ui-1" });
    expect(EventEnvelopeSchema.parse({
      id: "event-main-activity",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-23T00:00:00.000Z",
      type: "mainActivityUpdated",
      activity: { kind: "tool", toolCallId: "tool-1", toolName: "read", status: "running" },
    })).toMatchObject({ type: "mainActivityUpdated", activity: { toolName: "read" } });
    expect(EventEnvelopeSchema.parse({
      id: "event-main-ui-cancelled",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-23T00:00:00.000Z",
      type: "mainExtensionUiCancelled",
      requestId: "main-ui-1",
    })).toMatchObject({ type: "mainExtensionUiCancelled", requestId: "main-ui-1" });
  });

  it("detects nested unknown keys in event fixtures", () => {    const fixture = {
      id: "event-pointer-overlay",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "pointerOverlayRequested",
      request: {
        id: "pointer-001",
        x: 640,
        y: 360,
        screenBounds: { x: 0, y: 0, width: 1728, height: 1117, staleNestedKey: true },
        screenshotSize: { width: 1280, height: 827 },
      },
    };

    expect(unknownFixtureKeys(eventVariantSchema(fixture), fixture)).toContain("request.screenBounds.staleNestedKey");
  });

  it("matches every command fixture exactly to its schema", () => {
    for (const { path } of daemonFixtures(".request.json")) {
      const fixture = JSON.parse(readFileSync(path, "utf8"));
      expect(unknownFixtureKeys(commandVariantSchema(fixture), fixture)).toEqual([]);
    }
  });

  it("matches every event fixture exactly to its schema", () => {
    for (const { path } of daemonFixtures(".event.json")) {
      const fixture = JSON.parse(readFileSync(path, "utf8"));
      expect(unknownFixtureKeys(eventVariantSchema(fixture), fixture)).toEqual([]);
    }
  });

  it("keeps the refused sign-in presentation on a main quick reply", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "quick-reply-provider-auth-required.event.json"), "utf8"));

    // `.catch(undefined)` would drop a presentation the schema cannot read; this one must survive.
    expect(EventEnvelopeSchema.parse(fixture)).toMatchObject({
      type: "quickReply",
      text: fixture.text,
      presentation: { code: "providerAuthRequired" },
    });
  });

  it.each(["quick-reply-provider-sign-in-required.event.json", "quick-reply-request-failed.event.json"])("keeps the failure the app words from %s", (name) => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, name), "utf8"));
    expect(EventEnvelopeSchema.parse(fixture)).toMatchObject({ isError: true, presentation: fixture.presentation });
  });

  it("keeps Task completion routing and its independent failure flag", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "quick-reply-task-completion-failed.event.json"), "utf8"));
    expect(EventEnvelopeSchema.parse(fixture)).toMatchObject({
      type: "quickReply", replyKind: "taskCompletion", isError: true,
    });
  });

  it("pins the mainTurnSettled fixture variant and contextId", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "main-turn-settled.event.json"), "utf8"));

    expect(EventEnvelopeSchema.parse(fixture)).toMatchObject({
      type: "mainTurnSettled",
      contextId: "context-overlay-only-001",
      isFinal: true,
    });
  });

  it("ignores retired pointer radius fields", () => {
    const current = EventEnvelopeSchema.parse(pointerOverlayEvent());
    const legacy = EventEnvelopeSchema.parse(pointerOverlayEvent({ r: 24 }));

    expect(legacy).toEqual(current);
  });

  it("treats omitted and false annotation spotlight as equivalent visual defaults", () => {
    const omitted = EventEnvelopeSchema.parse(annotationOverlayEvent({
      id: "annotation-spotlight-omitted",
      shape: "rect",
      x: 10,
      y: 20,
      w: 30,
      h: 40,
    }));
    const explicitFalse = EventEnvelopeSchema.parse(annotationOverlayEvent({
      id: "annotation-spotlight-false",
      shape: "rect",
      x: 10,
      y: 20,
      w: 30,
      h: 40,
      spotlight: false,
    }));

    if (omitted.type !== "annotationOverlayRequested" || explicitFalse.type !== "annotationOverlayRequested") {
      throw new Error("Expected annotation overlay requests");
    }
    expect(omitted.request.annotations[0]?.spotlight).toBeUndefined();
    expect(explicitFalse.request.annotations[0]?.spotlight).toBe(false);
    expect(Boolean(omitted.request.annotations[0]?.spotlight)).toBe(Boolean(explicitFalse.request.annotations[0]?.spotlight));
  });

  it("accepts guide target and hover rectangles with a step, and refuses what they cannot carry", () => {
    const target = { id: "guide-1", shape: "target", x: 980, y: 716, w: 64, h: 24, label: "Send", step: "2/3" };
    const parsed = EventEnvelopeSchema.parse(annotationOverlayEvent(target));
    if (parsed.type !== "annotationOverlayRequested") throw new Error("Expected annotation overlay request");
    expect(parsed.request.annotations[0]).toMatchObject({ shape: "target", step: "2/3", label: "Send" });
    expect(() => EventEnvelopeSchema.parse(annotationOverlayEvent({ ...target, shape: "hover" }))).not.toThrow();

    for (const invalid of [
      { ...target, text: "note" },
      { ...target, replaceText: "note" },
      { ...target, spotlight: true },
      { ...target, commands: [{ type: "move", x: 1, y: 1 }, { type: "line", x: 2, y: 2 }] },
      { ...target, step: "second" },
      { ...target, w: undefined },
      { id: "rect-step", shape: "rect", x: 1, y: 1, w: 2, h: 2, step: "1/2" },
    ]) {
      expect(() => EventEnvelopeSchema.parse(annotationOverlayEvent(invalid))).toThrow();
    }
  });

  it("accepts a guide step without geometry and refuses geometry or decoration on it", () => {
    const step = { id: "guide-step-1", shape: "step", label: "Scroll down", step: "2/3" };
    const parsed = EventEnvelopeSchema.parse(annotationOverlayEvent(step));
    if (parsed.type !== "annotationOverlayRequested") throw new Error("Expected annotation overlay request");
    expect(parsed.request.annotations[0]).toMatchObject({ shape: "step", step: "2/3", label: "Scroll down" });
    expect(() => EventEnvelopeSchema.parse(annotationOverlayEvent({ id: "bare-step", shape: "step" }))).not.toThrow();

    for (const invalid of [
      { ...step, x: 1 },
      { ...step, x: 1, y: 2, w: 3, h: 4 },
      { ...step, x1: 1 },
      { ...step, spotlight: true },
      { ...step, text: "note" },
      { ...step, replaceText: "note" },
      { ...step, commands: [{ type: "move", x: 1, y: 1 }, { type: "line", x: 2, y: 2 }] },
      { ...step, step: "second" },
    ]) {
      expect(() => EventEnvelopeSchema.parse(annotationOverlayEvent(invalid))).toThrow();
    }
  });

  it("requires exactly one prepared visual variant", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "main-visual-narration-segment-prepared.event.json"), "utf8"));

    expect(() => EventEnvelopeSchema.parse({ ...fixture, visual: { kind: "point" } })).toThrow();
    expect(() => EventEnvelopeSchema.parse({ ...fixture, visual: { kind: "annotations" } })).toThrow();
  });

  it("accepts an empty committed visual segment without prose", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "main-visual-narration-segment-committed.event.json"), "utf8"));
    const parsed = EventEnvelopeSchema.parse({ ...fixture, text: undefined, sentenceCount: 0 });

    expect(parsed).toMatchObject({ type: "mainVisualNarrationSegmentCommitted", sentenceCount: 0 });
    if (parsed.type === "mainVisualNarrationSegmentCommitted") expect(parsed.text).toBeUndefined();
  });

  it("ignores retired annotation ttlMs fields", () => {
    const annotation = { id: "annotation-ttl", shape: "rect", x: 10, y: 20, w: 30, h: 40 } as const;
    const current = EventEnvelopeSchema.parse(annotationOverlayEvent(annotation));
    const legacy = EventEnvelopeSchema.parse(annotationOverlayEvent({ ...annotation, ttlMs: 5_000 }));

    expect(legacy).toEqual(current);
  });

  it("accepts structured PATH commands and rejects PATH spotlight", () => {
    const annotation = {
      id: "annotation-path",
      shape: "path",
      commands: [
        { type: "move", x: 10, y: 20 },
        { type: "cubic", c1x: 30, c1y: 40, c2x: 50, c2y: 60, x: 70, y: 80 },
      ],
    } as const;

    expect(EventEnvelopeSchema.parse(annotationOverlayEvent(annotation))).toMatchObject({
      type: "annotationOverlayRequested",
      request: { annotations: [annotation] },
    });
    expect(() => EventEnvelopeSchema.parse(annotationOverlayEvent({ ...annotation, spotlight: true }))).toThrow("path does not support spotlight");
  });

  it("rejects retired annotation circle, target, and text shapes", () => {
    for (const shape of ["circle", "target", "text"]) {
      expect(() => EventEnvelopeSchema.parse(annotationOverlayEvent({ id: `annotation-${shape}`, shape }))).toThrow();
    }
  });

  it("preserves optional browser selected text metadata", () => {
    expect(BrowserMetadataSchema.parse({ url: "https://example.com", title: "Example", selectedText: "highlight" })).toEqual({
      url: "https://example.com",
      title: "Example",
      selectedText: "highlight",
    });
  });

  it("lets createEmptyPickleSession name its session, and rejects an empty name", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "create-empty-pickle-session-named.request.json"), "utf8"));
    expect(CommandEnvelopeSchema.parse(fixture)).toMatchObject({ type: "createEmptyPickleSession", sessionId: "session-manual-pickle-001", dockGroupId: "group-001" });
    expect(() => CommandEnvelopeSchema.parse({ ...fixture, sessionId: "" })).toThrow();
    const unnamed = JSON.parse(readFileSync(join(contractsRoot, "create-empty-pickle-session.request.json"), "utf8"));
    expect(CommandEnvelopeSchema.parse(unnamed)).not.toHaveProperty("sessionId");
    const inWorktree = JSON.parse(readFileSync(join(contractsRoot, "create-empty-pickle-session-new-worktree.request.json"), "utf8"));
    expect(CommandEnvelopeSchema.parse(inWorktree)).toMatchObject({ type: "createEmptyPickleSession", newWorktree: true });
  });

  it("lets createPickleFromHandoff name its session, and rejects an empty name", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "create-pickle-from-handoff-named.request.json"), "utf8"));
    expect(CommandEnvelopeSchema.parse(fixture)).toMatchObject({ type: "createPickleFromHandoff", sessionId: "session-handoff-pickle-001" });
    expect(() => CommandEnvelopeSchema.parse({ ...fixture, sessionId: "" })).toThrow();
    const { sessionId: _named, ...unnamed } = fixture;
    expect(CommandEnvelopeSchema.parse(unnamed)).not.toHaveProperty("sessionId");
  });

  it("parses the Host-only commandFanout event with a positive daemon count", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "command-fanout.event.json"), "utf8"));
    expect(EventEnvelopeSchema.parse(fixture)).toMatchObject({ type: "commandFanout", commandId: "cmd-reload-plugins", daemonCount: 3 });
    expect(() => EventEnvelopeSchema.parse({ ...fixture, daemonCount: 0 })).toThrow();
  });

  it("preserves independent completion channels in session metadata", () => {
    const parsed = PickyAgentSessionSchema.parse({
      id: "session-dual-notification",
      title: "Dual notification",
      status: "running",
      createdAt: "2026-09-04T00:00:00.000Z",
      updatedAt: "2026-09-04T00:00:00.000Z",
      logs: [],
      tools: [],
      artifacts: [],
      changedFiles: [],
      notifyMainOnCompletion: false,
      notifyMacOSOnCompletion: true,
    });

    expect(parsed.notifyMainOnCompletion).toBe(false);
    expect(parsed.notifyMacOSOnCompletion).toBe(true);
  });

  it("parses Pickle session commands", () => {
    for (const command of [
      { type: "createEmptyPickleSession", context: { ...contextFixture(), source: "system" as const } },
      { type: "createPickleFromHandoff", context: contextFixture(), title: "Handoff", instructions: "Continue", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true },
      { type: "setNotifyMacOSOnCompletion", sessionId: "session-source", enabled: true },
      { type: "pinPickleSession", context: contextFixture(), title: "Pinned Pi session" },
      { type: "duplicatePickleSession", sessionId: "session-copy", sourceSessionId: "session-source" },
    ]) {
      expect(() =>
        CommandEnvelopeSchema.parse({
          id: `cmd-pickle-${command.type}`,
          protocolVersion: PROTOCOL_VERSION,
          ...command,
        }),
      ).not.toThrow();
    }
  });

  it("parses steer commands with optional captured context", () => {
    const parsed = CommandEnvelopeSchema.parse({
      id: "cmd-steer-context",
      protocolVersion: PROTOCOL_VERSION,
      type: "steer",
      sessionId: "session-001",
      text: "look at this screenshot",
      visualDslEnabled: true,
      context: {
        id: "context-steer",
        source: "text-follow-up",
        capturedAt: "2026-05-05T00:00:00.000Z",
        transcript: "look at this screenshot",
        screenshots: [{ id: "shot-1", label: "Main", path: "/tmp/shot.png" }],
        inkMarks: [],
  warnings: [],
      },
    });

    expect(parsed.type).toBe("steer");
    if (parsed.type === "steer") {
      expect(parsed.context?.screenshots[0]?.path).toBe("/tmp/shot.png");
      expect(parsed.visualDslEnabled).toBe(true);
    }
  });


  it("parses clearQueue commands for every queue kind", () => {
    for (const kind of ["steering", "followUp", "all"] as const) {
      expect(() =>
        CommandEnvelopeSchema.parse({
          id: `cmd-clear-${kind}`,
          protocolVersion: PROTOCOL_VERSION,
          type: "clearQueue",
          sessionId: "session-001",
          kind,
        }),
      ).not.toThrow();
    }
  });

  it("parses package operation commands and progress/completion events", () => {
    expect(CommandEnvelopeSchema.parse({
      id: "cmd-package-install",
      protocolVersion: PROTOCOL_VERSION,
      type: "installPackage",
      source: "npm:@example/plugin",
    })).toMatchObject({ type: "installPackage", source: "npm:@example/plugin" });

    expect(CommandEnvelopeSchema.parse({
      id: "cmd-package-setup",
      protocolVersion: PROTOCOL_VERSION,
      type: "setupPackage",
      source: "npm:@ryan_nookpi/pi-extension-cron",
    })).toMatchObject({ type: "setupPackage", source: "npm:@ryan_nookpi/pi-extension-cron" });

    expect(CommandEnvelopeSchema.parse({
      id: "cmd-package-remove",
      protocolVersion: PROTOCOL_VERSION,
      type: "removePackage",
      source: "npm:@example/plugin",
    })).toMatchObject({ type: "removePackage", source: "npm:@example/plugin" });

    expect(CommandEnvelopeSchema.parse({
      id: "cmd-package-check-updates",
      protocolVersion: PROTOCOL_VERSION,
      type: "checkPackageUpdates",
    })).toMatchObject({ type: "checkPackageUpdates" });

    expect(CommandEnvelopeSchema.parse({
      id: "cmd-package-update",
      protocolVersion: PROTOCOL_VERSION,
      type: "updatePackage",
      source: "npm:@example/plugin",
    })).toMatchObject({ type: "updatePackage", source: "npm:@example/plugin" });

    expect(EventEnvelopeSchema.parse({
      id: "event-package-updates",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "packageUpdatesAvailable",
      commandId: "cmd-package-check-updates",
      sources: ["npm:@example/plugin"],
    })).toMatchObject({ type: "packageUpdatesAvailable", sources: ["npm:@example/plugin"] });

    expect(EventEnvelopeSchema.parse({
      id: "event-package-updates-failed",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "packageUpdatesAvailable",
      commandId: "cmd-package-check-updates",
      sources: [],
      failed: true,
    })).toMatchObject({ type: "packageUpdatesAvailable", sources: [], failed: true });

    expect(EventEnvelopeSchema.parse({
      id: "event-package-progress",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "packageOperationProgress",
      requestId: "cmd-package-install",
      operation: "install",
      source: "npm:@example/plugin",
      message: "Installing npm:@example/plugin...",
    })).toMatchObject({ type: "packageOperationProgress", operation: "install" });

    expect(EventEnvelopeSchema.parse({
      id: "event-package-completed",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "packageOperationCompleted",
      requestId: "cmd-package-update",
      operation: "update",
      source: "npm:@example/plugin",
      ok: false,
      errorMessage: "npm was not found",
    })).toMatchObject({ type: "packageOperationCompleted", operation: "update", ok: false });

    expect(EventEnvelopeSchema.parse({
      id: "event-package-setup-completed",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "packageOperationCompleted",
      requestId: "cmd-package-setup",
      operation: "setup",
      source: "npm:@ryan_nookpi/pi-extension-cron",
      ok: true,
      packageChanged: false,
    })).toMatchObject({ type: "packageOperationCompleted", operation: "setup", packageChanged: false });
  });

  it("parses slim todo state updates including authoritative clears", () => {
    expect(EventEnvelopeSchema.parse(projectionTransactionEvent("event-todo-state", [
      { type: "todoSet", todoState: null },
    ]))).toMatchObject({
      type: "sessionProjectionTransaction",
      sessionId: "session-001",
      mutations: [{ type: "todoSet", todoState: null }],
    });
  });

  it("parses message rewind commands and events", () => {
    expect(CommandEnvelopeSchema.parse({
      id: "cmd-list-rewind",
      protocolVersion: PROTOCOL_VERSION,
      type: "listRewindTargets",
      sessionId: "session-001",
    })).toMatchObject({ type: "listRewindTargets", sessionId: "session-001" });

    expect(CommandEnvelopeSchema.parse({
      id: "cmd-runtime-options",
      protocolVersion: PROTOCOL_VERSION,
      type: "listSessionRuntimeOptions",
      sessionId: "session-001",
    })).toMatchObject({ type: "listSessionRuntimeOptions", sessionId: "session-001" });
    expect(CommandEnvelopeSchema.parse({
      id: "cmd-runtime-model",
      protocolVersion: PROTOCOL_VERSION,
      type: "setSessionModel",
      sessionId: "session-001",
      provider: "openai-codex",
      modelId: "gpt-5.5",
    })).toMatchObject({ type: "setSessionModel", provider: "openai-codex", modelId: "gpt-5.5" });
    expect(CommandEnvelopeSchema.parse({
      id: "cmd-runtime-thinking",
      protocolVersion: PROTOCOL_VERSION,
      type: "setSessionThinkingLevel",
      sessionId: "session-001",
      thinkingLevel: "high",
    })).toMatchObject({ type: "setSessionThinkingLevel", thinkingLevel: "high" });

    expect(CommandEnvelopeSchema.parse({
      id: "cmd-rewind",
      protocolVersion: PROTOCOL_VERSION,
      type: "rewindSession",
      sessionId: "session-001",
      entryId: "entry-user-2",
    })).toMatchObject({ type: "rewindSession", entryId: "entry-user-2" });

    expect(EventEnvelopeSchema.parse({
      id: "event-runtime-options",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "sessionRuntimeOptionsSnapshot",
      sessionId: "session-001",
      requestId: "cmd-runtime-options",
      models: [{ provider: "openai-codex", modelId: "gpt-5.5", displayName: "GPT-5.5", pattern: "openai-codex/gpt-5.5" }],
      globalScope: { mode: "exact", patterns: ["openai-codex/gpt-5.5"], editable: true, resolvedModelIds: ["openai-codex/gpt-5.5"] },
      thinkingLevels: ["low", "high"],
      currentModel: { provider: "openai-codex", modelId: "gpt-5.5" },
    })).toMatchObject({ type: "sessionRuntimeOptionsSnapshot", sessionId: "session-001", requestId: "cmd-runtime-options", globalScope: { resolvedModelIds: ["openai-codex/gpt-5.5"] }, thinkingLevels: ["low", "high"], currentModel: { provider: "openai-codex", modelId: "gpt-5.5" } });

    expect(EventEnvelopeSchema.parse({
      id: "event-rewind-targets",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "rewindTargetsSnapshot",
      sessionId: "session-001",
      requestId: "cmd-list-rewind",
      targets: [{ entryId: "entry-user-1", role: "user", preview: "A", createdAt: "2026-07-19T00:00:00.000Z" }],
    })).toMatchObject({ type: "rewindTargetsSnapshot", targets: [{ entryId: "entry-user-1", role: "user", preview: "A" }] });

    expect(EventEnvelopeSchema.parse({
      id: "event-rewound",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "sessionRewound",
      sessionId: "session-001",
      editorText: "B",
      removedIds: ["msg-user-b", "msg-agent-b"],
    })).toMatchObject({ type: "sessionRewound", editorText: "B", removedIds: ["msg-user-b", "msg-agent-b"] });
  });

  it("parses the rewind undo command and the events that carry an undo", () => {
    expect(CommandEnvelopeSchema.parse({ id: "cmd-undo", protocolVersion: PROTOCOL_VERSION, type: "undoRewind", sessionId: "session-001" })).toMatchObject({ type: "undoRewind" });
    expect(EventEnvelopeSchema.parse({
      id: "event-rewound-undo", protocolVersion: PROTOCOL_VERSION, timestamp: "2026-07-19T00:00:00.000Z",
      type: "sessionRewound", sessionId: "session-001", removedIds: [], removedMessageCount: 2, undoAvailable: true,
    })).toMatchObject({ removedMessageCount: 2, undoAvailable: true });
    expect(EventEnvelopeSchema.parse({
      id: "event-undone", protocolVersion: PROTOCOL_VERSION, timestamp: "2026-07-19T00:00:00.000Z",
      type: "sessionRewindUndone", sessionId: "session-001", restoredIds: ["msg-user-b"],
    })).toMatchObject({ type: "sessionRewindUndone", restoredIds: ["msg-user-b"] });
  });

  it("parses external push-to-talk control command and events", () => {
    expect(CommandEnvelopeSchema.parse({
      id: "cmd-ptt-press",
      protocolVersion: PROTOCOL_VERSION,
      type: "controlPushToTalkFromExternal",
      action: "press",
    })).toMatchObject({ type: "controlPushToTalkFromExternal", action: "press" });

    expect(CommandEnvelopeSchema.parse({
      id: "cmd-ptt-complete",
      protocolVersion: PROTOCOL_VERSION,
      type: "completePushToTalkControlRequest",
      requestId: "ptt-control-1",
    })).toMatchObject({ type: "completePushToTalkControlRequest", requestId: "ptt-control-1" });

    expect(EventEnvelopeSchema.parse({
      id: "event-ptt-request",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "pushToTalkControlRequested",
      requestId: "ptt-control-1",
      action: "release",
    })).toMatchObject({ type: "pushToTalkControlRequested", action: "release" });

    expect(EventEnvelopeSchema.parse({
      id: "event-ptt-ack",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "pushToTalkControlAck",
      commandId: "cmd-ptt-release",
      action: "release",
    })).toMatchObject({ type: "pushToTalkControlAck", action: "release" });
  });

  it("parses Picky settings commands and round-trip events", () => {
    expect(CommandEnvelopeSchema.parse({
      id: "cmd-settings-list",
      protocolVersion: PROTOCOL_VERSION,
      type: "listPickySettings",
      caller: "mainAgent",
    })).toMatchObject({ type: "listPickySettings", caller: "mainAgent" });

    expect(CommandEnvelopeSchema.parse({
      id: "cmd-settings-set",
      protocolVersion: PROTOCOL_VERSION,
      type: "setPickySettings",
      key: "hud.dockVisible",
      value: true,
      displayId: "display-1",
    })).toMatchObject({ type: "setPickySettings", key: "hud.dockVisible", value: true, displayId: "display-1" });

    expect(CommandEnvelopeSchema.parse({
      id: "cmd-settings-complete",
      protocolVersion: PROTOCOL_VERSION,
      type: "completePickySettingsRequest",
      requestId: "picky-settings-1",
      result: { key: "hud.dockVisible", value: true },
    })).toMatchObject({ type: "completePickySettingsRequest", requestId: "picky-settings-1" });

    expect(EventEnvelopeSchema.parse({
      id: "event-settings-request",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "pickySettingsRequested",
      requestId: "picky-settings-1",
      action: "set",
      key: "hud.dockVisible",
      value: true,
      toggle: false,
      displayId: "display-1",
      caller: "mainAgent",
    })).toMatchObject({ type: "pickySettingsRequested", action: "set", caller: "mainAgent" });

    expect(EventEnvelopeSchema.parse({
      id: "event-settings-ack",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-07-19T00:00:00.000Z",
      type: "pickySettingsAck",
      commandId: "cmd-settings-set",
      result: { key: "hud.dockVisible", value: true, persisted: true, applied: true, restartRequired: false, revision: 1 },
    })).toMatchObject({ type: "pickySettingsAck", commandId: "cmd-settings-set" });
  });

  it("parses session message events with full message payloads", () => {
    expect(() =>
      EventEnvelopeSchema.parse(projectionTransactionEvent("event-message-appended", [{
        type: "messageAppend",
        message: {
          id: "message-001",
          kind: "agent_text",
          createdAt: "2026-05-05T00:00:00.000Z",
          originatedBy: "main_agent",
          text: "Done",
          assistantRun: { model: "openai-codex/gpt-5.6", thinkingLevel: "max" },
        },
      }])),
    ).not.toThrow();
  });

  it("parses extension notify session message events with severity", () => {
    expect(() =>
      EventEnvelopeSchema.parse(projectionTransactionEvent("event-notify-message", [{
        type: "messageAppend",
        message: {
          id: "notify-001",
          kind: "system",
          createdAt: "2026-05-05T00:00:00.000Z",
          text: "Pi extension warning",
          notifyType: "warning",
        },
      }])),
    ).not.toThrow();
  });

  it("parses subagent invocation message events with optional activity fields", () => {
    expect(() =>
      EventEnvelopeSchema.parse(projectionTransactionEvent("event-subagent-invocation", [{
        type: "messageAppend",
        message: {
          id: "message-subagent-invocation",
          kind: "subagent_invocation",
          createdAt: "2026-08-02T00:00:00.000Z",
          subagentInvocation: {
            invocationId: "tool-subagent-1",
            action: "chain",
            planned: [{ agent: "worker", task: "Implement" }, { agent: "reviewer", task: "Review" }],
            completed: true,
          },
        },
      }])),
    ).not.toThrow();
    expect(PickyAgentSessionSchema.parse({
      id: "session-summary", title: "Pickle", status: "running", createdAt: "2026-08-02T00:00:00.000Z", updatedAt: "2026-08-02T00:00:00.000Z",
      logs: [], tools: [], artifacts: [], changedFiles: [], messageJournalAvailable: false,
    }).messageJournalAvailable).toBe(false);
    expect(PickyAgentSessionSchema.parse({
      id: "session-001", title: "Pickle", status: "running", createdAt: "2026-08-02T00:00:00.000Z", updatedAt: "2026-08-02T00:00:00.000Z",
      logs: [], tools: [], artifacts: [], changedFiles: [],
      messageJournalAvailable: false,
      subagentRuns: [{ runId: 1, agent: "worker", task: "Implement", status: "done", resultText: "Full markdown response", invocationId: "tool-subagent-1", lastActivity: { toolName: "edit", toolCallCount: 2, contextUsage: { tokens: 84_000, contextWindow: 200_000, percent: 42 } } }],
    }).subagentRuns[0]).toMatchObject({
      resultText: "Full markdown response",
      invocationId: "tool-subagent-1",
      lastActivity: { toolName: "edit", contextUsage: { tokens: 84_000, contextWindow: 200_000, percent: 42 } },
    });
  });

  it("parses agent activity session message events", () => {
    expect(() =>
      EventEnvelopeSchema.parse(projectionTransactionEvent("event-activity-message", [{
        type: "messageAppend",
        message: {
          id: "message-activity-001",
          kind: "agent_activity",
          createdAt: "2026-05-05T00:00:00.000Z",
          activitySnapshot: { edit: 1, bash: 2, thinking: 3, other: 4 },
        },
      }])),
    ).not.toThrow();
  });

  it("parses queue mutations and defaults absent scheduled messages", () => {
    const queueSet = {
      type: "queueSet",
      queuedSteers: [{ text: "steer", enqueuedAt: "2026-05-05T00:00:00.000Z" }],
      queuedFollowUps: [{ text: "follow", enqueuedAt: "2026-05-05T00:00:00.000Z" }],
      steeringMode: "one-at-a-time",
      followUpMode: "all",
    };

    const decoded = EventEnvelopeSchema.parse(projectionTransactionEvent("event-queue-updated", [queueSet]));
    if (decoded.type !== "sessionProjectionTransaction") throw new Error("Unexpected event type");
    expect(decoded.mutations[0]).toMatchObject({ type: "queueSet", steeringMode: "one-at-a-time", followUpMode: "all", scheduledMessages: [] });
    expect(() => EventEnvelopeSchema.parse(projectionTransactionEvent("event-queue-updated", [{ ...queueSet, steeringMode: undefined }]))).toThrow();
  });

  it("preserves absent, null, and value semantics for projection meta patches", () => {
    expect(PickySessionMetaPatchSchema.parse({})).toEqual({});
    expect(PickySessionMetaPatchSchema.parse({ cwd: null })).toEqual({ cwd: null });
    expect(PickySessionMetaPatchSchema.parse({ title: "Renamed Pickle" })).toEqual({ title: "Renamed Pickle" });
    expect(() => PickySessionMetaPatchSchema.parse({ finalAnswer: "owned elsewhere" })).toThrow();
  });

  // Literal per-field wire expectations, deliberately not read from the field
  // table, so a table edit that changes the contract fails here.
  it("pins which projection meta patch fields accept null", () => {
    const required = ["id", "title", "status", "createdAt", "updatedAt"];
    const clearable = [
      "cwd", "piSessionFilePath", "lastSummary", "thinkingPreview", "messageJournalAvailable", "contextUsage",
      "currentAssistantRun", "notifyMainOnCompletion", "notifyMacOSOnCompletion", "muteCompletionUnread", "archived", "archivedAt",
      "pinned", "lastRequest", "agentCycle", "asyncWorkSummary", "fastMode", "fastModeSupported", "unread", "runtimeRecovery", "titleOrigin",
      "promptCache",
    ];
    expect(Object.keys(PickySessionMetaPatchSchema.shape).sort()).toEqual([...required, ...clearable].sort());
    for (const field of required) expect(PickySessionMetaPatchSchema.safeParse({ [field]: null }).success, field).toBe(false);
    for (const field of clearable) expect(PickySessionMetaPatchSchema.parse({ [field]: null }), field).toEqual({ [field]: null });
  });

  it("keeps completion notification preferences tri-state in meta patches", () => {
    for (const field of ["notifyMainOnCompletion", "notifyMacOSOnCompletion"]) {
      expect(PickySessionMetaPatchSchema.parse({ [field]: true })).toEqual({ [field]: true });
      expect(PickySessionMetaPatchSchema.parse({ [field]: false })).toEqual({ [field]: false });
      expect(PickySessionMetaPatchSchema.parse({ [field]: null })).toEqual({ [field]: null });
      expect(PickySessionMetaPatchSchema.safeParse({ [field]: "false" }).success).toBe(false);
    }
  });

  it("validates meta patch values with the session field rules", () => {
    expect(PickySessionMetaPatchSchema.safeParse({ createdAt: "2026-08-24T09:00:00+0900" }).success).toBe(false);
    expect(PickySessionMetaPatchSchema.safeParse({ status: "idle" }).success).toBe(false);
    expect(PickySessionMetaPatchSchema.safeParse({ unknownField: true }).success).toBe(false);
    expect(PickySessionMetaPatchSchema.safeParse({
      asyncWorkSummary: {
        tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0,
        workRevision: 1, canReleaseRuntime: true, episode: { id: "episode-1", settled: true },
      },
    }).success).toBe(false);
  });

  it("defaults legacy session revisions to zero and rejects unsafe revisions", () => {
    const session = {
      id: "session-revision", title: "Revision", status: "running", createdAt: "2026-08-24T00:00:00.000Z", updatedAt: "2026-08-24T00:00:00.000Z",
      logs: [], tools: [], artifacts: [], changedFiles: [],
    };

    expect(PickyAgentSessionSchema.parse(session).revision).toBe(0);
    for (const revision of [-1, 1.5, Number.NaN]) {
      expect(() => PickyAgentSessionSchema.parse({ ...session, revision })).toThrow();
    }
  });

  it("requires ordered non-empty projection transactions and known mutation variants", () => {
    const transaction = {
      id: "event-projection-transaction",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-08-24T00:00:00.000Z",
      type: "sessionProjectionTransaction",
      sessionId: "session-001",
      epoch: "epoch-001",
      baseRevision: 3,
      revision: 4,
      mutations: [{ type: "metaPatch", patch: { status: "completed" } }],
    };

    expect(() => EventEnvelopeSchema.parse(transaction)).not.toThrow();
    expect(() => EventEnvelopeSchema.parse({ ...transaction, revision: 3 })).toThrow();
    expect(() => EventEnvelopeSchema.parse({ ...transaction, mutations: [] })).toThrow();
    expect(() => PickySessionProjectionMutationSchema.parse({ type: "unknown" })).toThrow();
  });

  it("rejects message replacements whose identifiers disagree", () => {
    expect(() => PickySessionProjectionMutationSchema.parse({
      type: "messageReplace",
      messageId: "message-original",
      message: { id: "message-replacement", kind: "agent_text", createdAt: "2026-08-24T00:00:00.000Z", text: "Updated answer" },
    })).toThrow();
  });

  it("rejects extension UI requests for another transaction session", () => {
    expect(() => EventEnvelopeSchema.parse({
      id: "event-projection-extension-ui",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-08-24T00:00:00.000Z",
      type: "sessionProjectionTransaction",
      sessionId: "session-001",
      epoch: "epoch-001",
      baseRevision: 3,
      revision: 4,
      mutations: [{
        type: "extensionUiRequestSet",
        request: {
          id: "extension-request-001",
          sessionId: "other-session",
          method: "confirm",
          createdAt: "2026-08-24T00:00:00.000Z",
        },
      }],
    })).toThrow();
  });

  it("round-trips every ownership mutation variant", () => {
    const mutations: Record<string, unknown> = {
      metaPatch: { type: "metaPatch", patch: { title: "Updated title" } },
      messageAppend: { type: "messageAppend", message: { id: "message-001", kind: "agent_text", createdAt: "2026-08-24T00:00:00.000Z", text: "Answer" } },
      messageReplace: { type: "messageReplace", messageId: "message-001", message: { id: "message-001", kind: "agent_text", createdAt: "2026-08-24T00:00:00.000Z", text: "Updated answer" } },
      messageRemove: { type: "messageRemove", messageId: "message-001" },
      messagesImport: { type: "messagesImport", messages: [] },
      logAppend: { type: "logAppend", line: "completed" },
      logsSet: { type: "logsSet", logs: [] },
      toolUpsert: { type: "toolUpsert", tool: { toolCallId: "tool-001", name: "read", status: "succeeded" } },
      toolsSet: { type: "toolsSet", tools: [] },
      todoSet: { type: "todoSet", todoState: null },
      subagentRunsSet: { type: "subagentRunsSet", runs: [] },
      asyncTaskDetailSet: { type: "asyncTaskDetailSet", detail: null },
      asyncControlSet: { type: "asyncControlSet", control: null },
      artifactUpsert: { type: "artifactUpsert", artifact: { id: "artifact-001", kind: "report", title: "Report", updatedAt: "2026-08-24T00:00:00.000Z" } },
      artifactsSet: { type: "artifactsSet", artifacts: [] },
      changedFilesSet: { type: "changedFilesSet", changedFiles: [] },
      queueSet: { type: "queueSet", queuedSteers: [], queuedFollowUps: [], scheduledMessages: [], heldInputs: [], steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" },
      activitySet: { type: "activitySet", activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 } },
      finalAnswerSet: { type: "finalAnswerSet", finalAnswer: null },
      extensionUiRequestSet: { type: "extensionUiRequestSet", request: null },
    };

    for (const [type, mutation] of Object.entries(mutations)) {
      expect(PickySessionProjectionMutationSchema.parse(mutation)).toEqual(mutation);
      expect(mutationNamesForOwnership()).toContain(type);
    }
  });

  it("carries scheduled messages in the queue projection and defaults them for older senders", () => {
    const scheduled = { id: "delay-1", text: "check the deploy", dueAt: "2026-05-05T00:05:00.000Z", createdAt: "2026-05-05T00:00:00.000Z" };

    expect(PickySessionProjectionMutationSchema.parse({
      type: "queueSet",
      queuedSteers: [],
      queuedFollowUps: [],
      scheduledMessages: [scheduled],
      steeringMode: "one-at-a-time",
      followUpMode: "one-at-a-time",
    })).toMatchObject({ scheduledMessages: [scheduled] });

    // A Picky app built before this field exists keeps decoding the mutation.
    expect(PickySessionProjectionMutationSchema.parse({
      type: "queueSet",
      queuedSteers: [],
      queuedFollowUps: [],
      steeringMode: "one-at-a-time",
      followUpMode: "one-at-a-time",
    })).toMatchObject({ scheduledMessages: [] });

    expect(PickyAgentSessionSchema.parse({
      id: "session-001",
      title: "Session",
      status: "running",
      createdAt: "2026-05-05T00:00:00.000Z",
      updatedAt: "2026-05-05T00:00:00.000Z",
      scheduledMessages: [scheduled],
    }).scheduledMessages).toEqual([scheduled]);
  });

  it("keeps projection mutation ownership and schema variants in exact parity", () => {
    // Revision envelopes and snapshot-only daemon recovery fields are not
    // field mutation variants. The latter have no Swift projection store.
    const nonMutationOwnership = new Set(["transactionEnvelope", "snapshotOnly"]);
    expect(new Set(PickySessionProjectionMutationVariantSchema.options.map((option) => option.shape.type.value))).toEqual(
      new Set(persistedSessionFieldOwnership.flatMap(mutationNames).filter((name) => !nonMutationOwnership.has(name))),
    );
  });

  it("keeps meta patch fields in exact parity with manifest ownership", () => {
    expect(new Set(Object.keys(PickySessionMetaPatchSchema.shape))).toEqual(
      new Set(persistedSessionFieldOwnership
        .filter((entry) => entry.v2Mutation === "metaPatch")
        .map((entry) => entry.field)),
    );
  });

  it("rejects inconsistent projection snapshot omission metadata", () => {
    const snapshot = {
      id: "event-projection-snapshot",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-08-24T00:00:00.000Z",
      type: "sessionProjectionSnapshot",
      requestId: "snapshot-001",
      sessionId: "session-001",
      epoch: "epoch-001",
      revision: 4,
      complete: false,
      omittedFields: ["messages"],
      projection: {
        id: "session-001",
        title: "Projection",
        status: "running",
        createdAt: "2026-08-24T00:00:00.000Z",
        updatedAt: "2026-08-24T00:00:00.000Z",
      },
    };

    expect(EventEnvelopeSchema.parse(snapshot)).toMatchObject({ type: "sessionProjectionSnapshot", complete: false, omittedFields: ["messages"] });
    expect(() => EventEnvelopeSchema.parse({ ...snapshot, complete: true })).toThrow();
    expect(() => EventEnvelopeSchema.parse({ ...snapshot, omittedFields: ["notAStoredSessionField"] })).toThrow();
    expect(() => EventEnvelopeSchema.parse({ ...snapshot, omittedFields: ["messages", "messages"] })).toThrow();
  });

  it("carries the live reply-writing signal without a session revision", () => {
    const event = {
      id: "event-reply-writing",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-08-24T00:00:00.000Z",
      type: "sessionReplyWritingUpdated" as const,
      sessionId: "session-001",
      writing: true,
    };

    expect(EventEnvelopeSchema.parse(event)).toMatchObject(event);
    expect(EventEnvelopeSchema.parse({ ...event, writing: false })).toMatchObject({ writing: false });
    expect(() => EventEnvelopeSchema.parse({ ...event, writing: "yes" })).toThrow();
    // Deliberately not a persisted session field: streaming must stay free of durable writes.
    expect(Object.keys(PickyAgentSessionSchema.shape)).not.toContain("isWritingReply");
  });

  it("carries the live tool-call preparing signal without a session revision", () => {
    const event = {
      id: "event-tool-call-preparing",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-08-24T00:00:00.000Z",
      type: "sessionToolCallPreparingUpdated" as const,
      sessionId: "session-001",
      preparing: true,
    };

    expect(EventEnvelopeSchema.parse(event)).toMatchObject(event);
    expect(EventEnvelopeSchema.parse({ ...event, preparing: false })).toMatchObject({ preparing: false });
    expect(() => EventEnvelopeSchema.parse({ ...event, preparing: "yes" })).toThrow();
  });

  it("carries the live auto-retry signal and its clear without a session revision", () => {
    const event = {
      id: "event-auto-retry",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-10-04T00:00:00.000Z",
      type: "sessionAutoRetryUpdated" as const,
      sessionId: "session-001",
      retry: { attempt: 6, maxAttempts: 15, errorCode: "429", errorMessage: "Usage credits are required for fast mode." },
    };

    expect(EventEnvelopeSchema.parse(event)).toMatchObject(event);
    expect(EventEnvelopeSchema.parse({ ...event, retry: null })).toMatchObject({ retry: null });
    expect(EventEnvelopeSchema.parse({ ...event, retry: { attempt: 1, maxAttempts: 3, errorMessage: "fetch failed" } })).toMatchObject({ retry: { errorMessage: "fetch failed" } });
    expect(() => EventEnvelopeSchema.parse({ ...event, retry: { attempt: 1, maxAttempts: 3 } })).toThrow();
    // When Pi sends the request again reaches the app, which counts down to it.
    const timed = { ...event.retry, retryAt: "2026-10-04T00:00:12.000Z" };
    expect(EventEnvelopeSchema.parse({ ...event, retry: timed })).toMatchObject({ retry: timed });
    // A request waiting for the Mac's network is not a counted retry.
    const networkWait = { attempt: 0, maxAttempts: 0, errorMessage: "fetch failed", waitingForNetwork: true };
    expect(EventEnvelopeSchema.parse({ ...event, retry: networkWait })).toMatchObject({ retry: networkWait });
  });

  it("validates session projection bootstrap membership completion", () => {
    const completion = {
      id: "event-projection-bootstrap-complete",
      protocolVersion: PROTOCOL_VERSION,
      timestamp: "2026-08-25T00:00:00.000Z",
      type: "sessionProjectionBootstrapComplete" as const,
      epoch: "epoch-001",
      bootstrapId: "register-capabilities-command-001",
      sessionIds: ["session-001", "session-002"],
    };

    expect(EventEnvelopeSchema.parse(completion)).toMatchObject(completion);
    expect(EventEnvelopeSchema.parse(completion)).not.toHaveProperty("partial");
    expect(EventEnvelopeSchema.parse({ ...completion, partial: true })).toMatchObject({ partial: true });
    expect(() => EventEnvelopeSchema.parse({ ...completion, partial: "yes" })).toThrow();
    expect(() => EventEnvelopeSchema.parse({ ...completion, epoch: "" })).toThrow();
    expect(() => EventEnvelopeSchema.parse({ ...completion, bootstrapId: "" })).toThrow();
    expect(() => EventEnvelopeSchema.parse({ ...completion, sessionIds: ["session-001", ""] })).toThrow();
    expect(() => EventEnvelopeSchema.parse({ ...completion, sessionIds: ["session-001", "session-001"] })).toThrow("sessionIds must not contain duplicates");
  });

  it("keeps v2 projection events server-owned", () => {
    const serverSource = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
    expect(serverSource).not.toMatch(/(?:broadcast|send)\(\{[\s\S]{0,300}type:\s*["']sessionProjection(?:Transaction|Snapshot)["']/);
  });

  function mutationNamesForOwnership() {
    return persistedSessionFieldOwnership.flatMap(mutationNames);
  }

  it("accepts the dormant session projection capability without changing legacy registrations", () => {
    const base = {
      id: "cmd-register-app-capabilities",
      protocolVersion: PROTOCOL_VERSION,
      type: "registerAppCapabilities" as const,
    };

    expect(CommandEnvelopeSchema.parse({ ...base, capabilities: ["externalEntry"] })).toMatchObject({
      capabilities: ["externalEntry"],
    });
    expect(CommandEnvelopeSchema.parse({ ...base, capabilities: ["sessionProjectionV2"] })).toMatchObject({
      capabilities: ["sessionProjectionV2"],
    });
  });

  it("accepts the app's declared desktop profile and still classifies a registration without one", () => {
    const fixture = JSON.parse(readFileSync(join(contractsRoot, "register-app-capabilities.command.json"), "utf8"));
    const parsed = CommandEnvelopeSchema.parse(fixture);
    expect(parsed).toMatchObject({ type: "registerAppCapabilities", profile: "desktop" });
    expect(resolveClientProfile({
      declaredProfile: parsed.type === "registerAppCapabilities" ? parsed.profile : undefined,
      capabilities: parsed.type === "registerAppCapabilities" ? parsed.capabilities : [],
    })).toBe("desktop");

    // The capability fallback stays in place for app builds that predate the field.
    const { profile: _profile, ...withoutProfile } = fixture;
    const legacy = CommandEnvelopeSchema.parse(withoutProfile);
    expect(legacy.type === "registerAppCapabilities" && legacy.profile).toBeUndefined();
    expect(resolveClientProfile({ capabilities: withoutProfile.capabilities })).toBe("desktop");
  });

  it("requires projection snapshot recovery command and request IDs to match", () => {
    expect(CommandEnvelopeSchema.parse({
      id: "recovery-001",
      protocolVersion: PROTOCOL_VERSION,
      type: "getSessionProjectionSnapshot",
      requestId: "recovery-001",
      sessionId: "session-001",
    })).toMatchObject({
      id: "recovery-001",
      type: "getSessionProjectionSnapshot",
      requestId: "recovery-001",
      sessionId: "session-001",
    });

    expect(() => CommandEnvelopeSchema.parse({
      id: "cmd-projection-recovery",
      protocolVersion: PROTOCOL_VERSION,
      type: "getSessionProjectionSnapshot",
      requestId: "recovery-001",
      sessionId: "session-001",
    })).toThrow("getSessionProjectionSnapshot requestId must equal command id");
  });

  it("rejects invalid protocol versions", () => {
    const result = CommandEnvelopeSchema.safeParse({ id: "bad", protocolVersion: "old", type: "listMainMessages" });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toContainEqual(expect.objectContaining({ code: "invalid_value", path: ["protocolVersion"] }));
  });
});

describe("tool history structured result compatibility", () => {
  const fixture = JSON.parse(readFileSync(join(contractsRoot, "tool-history-detail-result.event.json"), "utf8"));
  it("preserves optional structured answers and accepts older payloads", () => {
    expect(eventVariantSchema(fixture).parse(fixture)).toHaveProperty("structuredResult", fixture.structuredResult);
    const legacy = { ...fixture }; delete legacy.structuredResult;
    expect(eventVariantSchema(legacy).parse(legacy)).not.toHaveProperty("structuredResult");
  });
  it("rejects oversized or non-string structured answers", () => {
    const schema = eventVariantSchema(fixture);
    expect(schema.safeParse({ ...fixture, structuredResult: "x".repeat(16384) }).success).toBe(true);
    expect(schema.safeParse({ ...fixture, structuredResult: "x".repeat(16385) }).success).toBe(false);
    expect(schema.safeParse({ ...fixture, structuredResult: { value: "answer" } }).success).toBe(false);
  });
});

describe("annotation overlay rect translation body", () => {
  it("accepts a rect callout with a body and rejects bodies on shapes that cannot render one", () => {
    expect(PickyAnnotationOverlayAnnotationSchema.safeParse({ id: "r", shape: "rect", x: 1, y: 2, w: 3, h: 4, text: "번역", label: "제목", spotlight: true }).success).toBe(true);
    expect(PickyAnnotationOverlayAnnotationSchema.safeParse({ id: "r", shape: "rect", x: 1, y: 2, w: 3, h: 4 }).success).toBe(true);
    expect(PickyAnnotationOverlayAnnotationSchema.safeParse({ id: "r", shape: "rect", x: 1, y: 2, w: 3, h: 4, text: "" }).success).toBe(false);
    expect(PickyAnnotationOverlayAnnotationSchema.safeParse({ id: "r", shape: "rect", x: 1, y: 2, w: 3, h: 4, text: "   " }).success).toBe(false);
    expect(PickyAnnotationOverlayAnnotationSchema.safeParse({ id: "r", shape: "rect", x: 1, y: 2, w: 3, h: 4, text: "가".repeat(501) }).success).toBe(false);
    expect(PickyAnnotationOverlayAnnotationSchema.safeParse({ id: "l", shape: "line", x1: 1, y1: 2, x2: 3, y2: 4, text: "번역" }).success).toBe(false);
    expect(PickyAnnotationOverlayAnnotationSchema.safeParse({ id: "r", shape: "rect", x: 1, y: 2, w: 3, h: 4, replaceText: "시작하기", text: "설명" }).success).toBe(true);
    expect(PickyAnnotationOverlayAnnotationSchema.safeParse({ id: "r", shape: "rect", x: 1, y: 2, w: 3, h: 4, replaceText: " " }).success).toBe(false);
    expect(PickyAnnotationOverlayAnnotationSchema.safeParse({ id: "l", shape: "line", x1: 1, y1: 2, x2: 3, y2: 4, replaceText: "번역" }).success).toBe(false);
    expect(PickyAnnotationOverlayAnnotationSchema.safeParse({
      id: "p",
      shape: "path",
      commands: [{ type: "move", x: 1, y: 1 }, { type: "line", x: 2, y: 2 }],
      text: "번역",
    }).success).toBe(false);
  });
});
