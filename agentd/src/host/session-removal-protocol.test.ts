import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EventEnvelopeSchema } from "../protocol.js";
import { SessionProjectionRemovedEventSchema } from "./session-removal-protocol.js";

const fixture = JSON.parse(readFileSync(new URL("../../../contracts/session-removal/session-projection-removed.event.json", import.meta.url), "utf8")) as unknown;

describe("the removal frame the Host sends when another client deleted a session", () => {
  it("matches its fixture and names the session", () => {
    expect(SessionProjectionRemovedEventSchema.parse(fixture)).toMatchObject({ type: "sessionProjectionRemoved", sessionId: "session-1" });
    expect(SessionProjectionRemovedEventSchema.safeParse({ ...(fixture as object), sessionId: "" }).success).toBe(false);
  });

  it("belongs to the Host: no daemon's event union lists it", () => {
    expect(EventEnvelopeSchema.safeParse(fixture).success).toBe(false);
  });
});
