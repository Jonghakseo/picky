import { expect, it } from "vitest";
import { actionFailure, actionOf, refusedName } from "./action-failure";

const failure = (message: string, code = "failed", uncertain = false) => ({ code, message, uncertain });

// parity: P21-153, P22-127, P22-033
it("names the action and its cause", () => {
  expect(actionFailure("createPickle", failure("The folder is gone."))).toEqual({ title: "hud.actionFailure.createPickle", reason: "The folder is gone." });
  expect(actionFailure("undoRewind", failure("Something followed."))).toEqual({ title: "hud.actionFailure.undoRewind", reason: "Something followed." });
  expect(actionFailure("duplicate", failure("ENOENT", "workingDirectoryMissing")).reason).toBe("hud.workingFolder.missing.title");
  expect(actionFailure("rewind", failure("silence", "noAnswer", true)).reason).toBe("desktop.toast.uncertain.detail");
  expect([actionOf("folders.pin"), actionOf("folders.removeRecent"), actionOf("dock.renameGroup")]).toEqual(["updateFolderList", "updateFolderList", undefined]);
});

// parity: P22-125, P22-126
it("says of a name whether it is wrong, too early, or not known to be saved", () => {
  const reason = (...of: Parameters<typeof failure>) => actionFailure("rename", failure(...of));
  expect(reason("busy", "ownerUnavailable")).toEqual({ title: "hud.actionFailure.rename", reason: "hud.rename.error.ownerUnavailable" });
  expect([reason("busy", "runtimeRestarting"), reason("rule", "invalid"), reason("silence", "noAnswer", true), reason("disk full")].map((said) => said.reason)).toEqual(["hud.rename.error.ownerUnavailable", "hud.rename.error.invalidName", "hud.rename.error.unconfirmed", "disk full"]);
});

// parity: P22-121
it("takes 1 to 200 characters as a person counts them, and refuses line breaks instead of taking them out", () => {
  const takes = (name: string) => refusedName(name) === undefined;
  expect([takes("x"), takes("\u{1f95d}".repeat(200)), takes("  padded  ")]).toEqual([true, true, true]);
  expect([takes("  "), takes("\u{1f95d}".repeat(201)), takes("a\nb"), takes("name\n"), takes("a\u0007")]).toEqual([false, false, false, false, false]);
});
