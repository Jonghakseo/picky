import { afterEach, describe, expect, it } from "vitest";

import { archiveUndoOffer, dismissArchiveUndo, offerArchiveUndo } from "./archive-undo";

afterEach(() => {
  archiveUndoOffer.value = undefined;
});

describe("the archive undo offer", () => {
  it("shows the archived Pickle and closes when dismissed", () => {
    const offer = offerArchiveUndo("s1", "Fix login");
    expect(archiveUndoOffer.value).toEqual({ id: offer.id, sessionId: "s1", title: "Fix login" });
    dismissArchiveUndo(offer.id);
    expect(archiveUndoOffer.value).toBeUndefined();
  });

  it("is replaced by the next archive, and the first one's timer cannot close the second", () => {
    const first = offerArchiveUndo("s1", "One");
    const second = offerArchiveUndo("s2", "Two");
    dismissArchiveUndo(first.id);
    expect(archiveUndoOffer.value?.sessionId).toBe("s2");
    dismissArchiveUndo(second.id);
    expect(archiveUndoOffer.value).toBeUndefined();
  });
});
