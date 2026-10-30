/**
 * A Pickle creation that certainly did not happen: the Host refused it, or nothing was sent to it.
 * Any other failure (a timeout, a Host that disconnected with the request in flight, an error after
 * the Pickle was made) leaves it unknown whether the Pickle exists, so callers must not undo work
 * the Pickle may already be using.
 */
export class PickleNotCreatedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PickleNotCreatedError";
  }
}
