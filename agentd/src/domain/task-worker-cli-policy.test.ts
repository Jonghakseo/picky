import { describe, expect, it } from "vitest";
import { taskWorkerCliRefusal } from "./task-worker-cli-policy.js";

const worker = { PICKY_TASK_WORKER: "1" };

describe("taskWorkerCliRefusal", () => {
  it("refuses commands that start an agent, stop or regroup Pickles, reach the main agent, or change global state", () => {
    for (const command of [
      "pickle-create", "pickle-abort",
      "pickle-group-create", "pickle-group-add", "pickle-group-remove", "pickle-group-remove-members", "pickle-group-delete",
      "submit", "ptt", "press", "release", "status",
      "settings-set", "mcp-add", "alarm-add", "alarm-cancel", "alarm-snooze",
      // Meetings can be read, never recorded, edited, briefed, handed off, or deleted from a worker.
      "meeting-record-start", "meeting-memo", "meeting-memo-set", "meeting-context", "meeting-brief", "meeting-settings", "meeting-handoff", "meeting-delete", "meeting-material-add", "meeting-material-text", "meeting-material-reread", "meeting-material-remove",
    ]) {
      expect(taskWorkerCliRefusal(command, worker), command).toMatch(/not available inside a Picky Task/);
    }
  });

  it("lets the worker inspect Picky, read meetings, and handle Pickles that already exist", () => {
    for (const command of [
      "whoami", "pickle-list", "pickle-group-list", "settings-list", "settings-get", "mcp-list", "alarm-list",
      "pickle-followup", "pickle-steer", "pickle-rename", "pickle-notify", "pickle-archive", "pickle-unarchive",
      "meeting-list", "meeting-show", "meeting-search", "meeting-transcript", "meeting-actions", "meeting-materials",
    ]) {
      expect(taskWorkerCliRefusal(command, worker), command).toBeUndefined();
    }
  });

  it("leaves callers outside a Task worker alone", () => {
    expect(taskWorkerCliRefusal("pickle-create", {})).toBeUndefined();
    expect(taskWorkerCliRefusal("pickle-create", { PICKY_TASK_WORKER: "0" })).toBeUndefined();
  });

  it("refuses `picky device` inside a worker: its environment carries no caller identity, so the app would see an anonymous external caller", () => {
    expect(taskWorkerCliRefusal("device", worker)).toMatch(/not available inside a Picky Task/);
  });
});
