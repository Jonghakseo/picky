/**
 * The meeting fixtures in contracts/meetings/ are the wire contract the Swift app decodes (PickyMeetingProtocolTests). Each one must
 * parse with the schema the Host uses, so a fixture and the TypeScript contract cannot drift apart.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MeetingCaptureRequestedEventSchema,
  MeetingCommandResultEventSchema,
  MeetingCommandSchema,
  MeetingRecoveryRequestedEventSchema,
  MeetingReplyChunkEventSchema,
  MeetingsSnapshotEventSchema,
  MeetingTranscriptionCancelledEventSchema,
  MeetingTranscriptionRequestedEventSchema,
} from "./meeting-protocol.js";

const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../contracts/meetings");
const files = readdirSync(directory).filter((name) => name.endsWith(".json")).sort();

const EVENT_SCHEMAS = {
  meetingCommandResult: MeetingCommandResultEventSchema,
  meetingsSnapshot: MeetingsSnapshotEventSchema,
  meetingCaptureRequested: MeetingCaptureRequestedEventSchema,
  meetingTranscriptionRequested: MeetingTranscriptionRequestedEventSchema,
  meetingTranscriptionCancelled: MeetingTranscriptionCancelledEventSchema,
  meetingRecoveryRequested: MeetingRecoveryRequestedEventSchema,
  meetingReplyChunk: MeetingReplyChunkEventSchema,
} as const;

describe("contracts/meetings fixtures", () => {
  it.each(files)("%s parses with the Host's schema", (name) => {
    const fixture = JSON.parse(readFileSync(path.join(directory, name), "utf8")) as { type: keyof typeof EVENT_SCHEMAS };
    if (name.endsWith(".command.json")) {
      expect(MeetingCommandSchema.safeParse(fixture).success, name).toBe(true);
    } else {
      const schema = EVENT_SCHEMAS[fixture.type];
      expect(schema, `no schema for ${fixture.type}`).toBeDefined();
      const parsed = schema.safeParse(fixture);
      expect(parsed.success, parsed.success ? name : JSON.stringify(parsed.error.issues)).toBe(true);
    }
  });

});
