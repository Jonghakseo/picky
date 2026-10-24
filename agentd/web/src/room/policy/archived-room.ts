/**
 * The archived Pickle's room: a restore bar stands where the composer would be.
 *
 * The daemon refuses input to an archived Pickle, but each refused command still
 * wakes the Pickle's child on the Host, and an archived Pickle's child is never
 * idle-released. So the phone asks for the restore first and offers no composer
 * until the room's state flips back (the room list carries `archived`).
 */
import type { RemoteCommand, RemoteRoom } from "../../../../src/remote/protocol";
import { SingleFlightSubmitter } from "./submit";

export function showsRestoreBar(room: Pick<RemoteRoom, "kind" | "archived">): boolean {
  return room.kind !== "main" && room.archived;
}

export type ArchiveToggleOutcome = "busy" | { ok: boolean; archiving: boolean };

/**
 * The header's archive button and the restore bar's button share this. One
 * request at a time: a second tap would arrive after the list flipped and
 * undo the first.
 */
export class ArchiveToggle {
  private readonly submitter: SingleFlightSubmitter;

  constructor(
    private readonly send: (command: RemoteCommand) => Promise<boolean>,
    onBusyChange: (busy: boolean) => void = () => {},
  ) {
    this.submitter = new SingleFlightSubmitter(onBusyChange);
  }

  async press(room: Pick<RemoteRoom, "id" | "archived">): Promise<ArchiveToggleOutcome> {
    const archiving = !room.archived;
    let ok = false;
    const outcome = await this.submitter.run({
      take: () => true,
      send: async () => {
        ok = await this.send({ type: "session.archive", sessionId: room.id, archived: archiving });
        return ok;
      },
    });
    return outcome === "busy" ? "busy" : { ok, archiving };
  }
}
