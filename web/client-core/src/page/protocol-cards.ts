/** What the cards of one Pickle have in common, on whichever display they stand. For as long as Picky runs, as on the Mac. */
export interface CardMemory {
  /** The plan's list is unfolded. client-core folds it when the plan ends, starts again or goes away. */
  planOpen?: boolean;
  /** The time of the pull request's news that the user put off. */
  laterAt?: string;
  /** Reviewers asked again from the popover who have not answered. */
  askedAgain?: string[];
  /** A message of a composer is on its way; no other one leaves until it is answered. client-core runs the send, and says so. */
  sending?: boolean;
}

export interface CardTopicStates {
  /** By Pickle; one that is not here has nothing to remember. */
  cards: Record<string, CardMemory>;
}

export interface CardCommands {
  /** Replaces the fields that are given. Never refused: a card may be faster than its Pickle's list. */
  "ui.keepCard": { args: { sessionId: string } & Omit<CardMemory, "sending">; result: null };
}

/** `reconcileTodoProgress`: a plan folds once when it ends, and starts folded when it starts again or went away. Undefined: no plan. */
export function foldsPlan(wasComplete: boolean | undefined, isComplete: boolean | undefined): boolean {
  return isComplete === undefined || (wasComplete !== undefined && wasComplete !== isComplete);
}
