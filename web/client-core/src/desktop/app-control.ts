/**
 * `picky open`, `picky stop`, and `picky main-new` (`PickyAppControlResponder.swift`): each does what the matching control in Picky's
 * windows does. The answers go to a terminal, so they are plain English.
 */
import type { HostCommand, HostFrame } from "../host/host-client";
import type { CommandName, CommandOutcome } from "../page/protocol";
import { LINK_FORMS, parsePickyLink, type HubWindow } from "./deep-link";

export interface AppControlOptions {
  send(command: HostCommand): void;
  run(name: Extract<CommandName, "main.abort" | "main.new">): Promise<CommandOutcome>;
  openWindow(window: HubWindow): Promise<void>;
  pickle(sessionId: string): "open" | "archived" | "missing";
  openCard(sessionId: string): void;
}

class Refusal extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export class AppControl {
  private startsConversation = false;

  constructor(private readonly options: AppControlOptions) {}

  /** Takes a request of the CLI; returns false for any other frame. */
  receive(frame: HostFrame): boolean {
    if (frame.type !== "appControlRequested") return false;
    const requestId = frame.requestId as string;
    this.perform(frame.action as string, frame.target as string | undefined).then(
      () => this.options.send({ type: "completeAppControl", requestId }),
      (error: Error) => this.options.send({ type: "completeAppControl", requestId, errorCode: error instanceof Refusal ? error.code : "APP_CONTROL_FAILED", errorMessage: error.message || "Picky could not do this." }),
    );
    return true;
  }

  private async perform(action: string, target: string | undefined): Promise<void> {
    switch (action) {
      case "open": return await this.open(target);
      case "stopMain": {
        if (!(await this.options.run("main.abort")).ok) throw new Refusal("APP_CONTROL_FAILED", "Picky could not stop the main agent.");
        return;
      }
      case "newMainConversation": {
        if (this.startsConversation) throw new Refusal("APP_CONTROL_FAILED", "Picky could not start a new main conversation.");
        this.startsConversation = true;
        try {
          return requireDone(await this.options.run("main.new"), "Picky could not start a new main conversation.");
        } finally {
          this.startsConversation = false;
        }
      }
      case "messengerStatus": case "messengerConnect": case "messengerOwnerLink": case "messengerOff":
        throw new Refusal("APP_CONTROL_UNAVAILABLE", "Remote access is not available in this Picky.");
      default: throw new Refusal("APP_CONTROL_ACTION_UNKNOWN", `This version of Picky cannot do ${action}. Update Picky and try again.`);
    }
  }

  private async open(target: string | undefined): Promise<void> {
    if (!target) throw new Refusal("APP_CONTROL_TARGET_REQUIRED", `Name what to open: ${LINK_FORMS}.`);
    const link = parsePickyLink(target);
    if (!link) throw new Refusal("APP_CONTROL_TARGET_UNKNOWN", `Picky cannot open ${target}. Use ${LINK_FORMS}.`);
    if (link.kind === "window") return await this.options.openWindow(link.window);
    const { sessionId } = link;
    switch (this.options.pickle(sessionId)) {
      case "open": return this.options.openCard(sessionId);
      case "archived": throw new Refusal("APP_CONTROL_PICKLE_ARCHIVED", `Pickle ${sessionId} is archived. Run picky pickle-unarchive ${sessionId} first, then open it.`);
      case "missing": throw new Refusal("APP_CONTROL_TARGET_NOT_FOUND", `No Pickle with id ${sessionId} is on this computer.`);
    }
  }
}

function requireDone(outcome: CommandOutcome, message: string): void {
  if (!outcome.ok) throw new Refusal("APP_CONTROL_FAILED", outcome.error.message || message);
}
