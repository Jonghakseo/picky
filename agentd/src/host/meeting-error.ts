import type { MeetingErrorCode } from "./meeting-protocol.js";

export class MeetingError extends Error {
  constructor(readonly code: MeetingErrorCode, message: string) {
    super(message);
  }
}
