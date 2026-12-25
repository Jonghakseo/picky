/** Shows client-core's notices as toasts and takes them down again. What a toast says and carries is in notices.ts. */
import { createHash } from "node:crypto";
import { Notification } from "electron";
import type { ShellNotice } from "../../../web/client-core/src/shell/port";
import type { CompletionNotice } from "../../../web/client-core/src/page/protocol";
import type { ToCore } from "./core-process";
import type { Log } from "./log";
import { launchArgument, readLaunchArgument, targetOf, toastXml, type NoticeTarget } from "./notices";

export interface NoticeCenterOptions {
  send(message: ToCore): void;
  completions(): readonly CompletionNotice[];
  /** For a toast client-core no longer knows. */
  open(target: NoticeTarget): void;
  log: Log;
}

/** Windows allows 64 characters. */
const tag = (noticeId: string): string => createHash("sha256").update(noticeId).digest("hex").slice(0, 32);

export class NoticeCenter {
  /** Held: the events of a notification that is collected are lost. */
  private readonly shown = new Map<string, Notification>();

  constructor(private readonly options: NoticeCenterOptions) {
    // Also for the click that started Picky.
    Notification.handleActivation(({ arguments: launch }) => this.clicked(launch));
    // Without this call no activation arrived at a cold start.
    options.log("notices", { isSupported: Notification.isSupported() });
  }

  show(notice: ShellNotice): void {
    const { send, log } = this.options;
    if (notice.replaces !== undefined) this.withdraw(notice.replaces);
    const target = targetOf(notice.id, this.options.completions());
    // One with the same tag takes the place of the earlier one.
    const toast = new Notification({ id: tag(notice.id), toastXml: toastXml(notice, launchArgument(notice.id, target)) });
    this.shown.set(notice.id, toast);
    toast.on("show", () => send({ type: "notice", id: notice.id, event: "shown" }));
    toast.on("failed", (_event, error) => log("a notice was not shown", { error }));
    toast.on("close", ({ reason }) => {
      // One that only timed out is still in the notification center.
      if (reason === "userCanceled" && this.shown.get(notice.id) === toast) send({ type: "notice", id: notice.id, event: "dismissed" });
    });
    toast.show();
  }

  /** By its tag, so that also a toast of an earlier run goes. */
  withdraw(noticeId: string): void {
    this.shown.delete(noticeId);
    Notification.remove(tag(noticeId));
  }

  private clicked(launch: string): void {
    const click = readLaunchArgument(launch);
    this.options.log("a notice was clicked", { isKnown: click !== undefined });
    if (!click) return;
    const { noticeId, target } = click;
    // client-core knows what it showed itself; what is left from an earlier run says so in its address.
    if (this.shown.delete(noticeId)) this.options.send({ type: "notice", id: noticeId, event: "clicked" });
    else if (target) this.options.open(target);
  }
}
