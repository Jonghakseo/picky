/**
 * What an app's requests fail with when the other side refused them. The room reads `status` alone, to say why an upload
 * (`RoomActions.upload`, room/contract.ts) did not go; an app raises it from its own transport.
 */
export class TransportError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** On a 429 from the gateway's lockout: seconds until it lifts. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "TransportError";
  }
}
