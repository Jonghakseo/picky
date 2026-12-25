/**
 * System notifications. Each toast carries a `picky://notice` address as its launch argument, so a click also works after Picky was
 * closed: Windows starts it again and hands the argument over once. Titles and texts alone would come back without one.
 */
import type { NoticeTarget, ShellNotice } from "../../../web/client-core/src/shell/port";

const escapeXml = (text: string): string =>
  // XML 1.0 has no way to write most control characters.
  text.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "").replace(/[&<>"']/g, (character) => `&#${character.codePointAt(0)!};`);

export function toastXml({ title, subtitle, body, silent }: ShellNotice, launch: string): string {
  const lines = [title, subtitle, body].filter((line): line is string => line !== undefined && line !== "");
  return `<toast launch="${escapeXml(launch)}"><visual><binding template="ToastGeneric">${lines.map((line) => `<text>${escapeXml(line)}</text>`).join("")}</binding></visual>`
    + `${silent ? '<audio silent="true"/>' : ""}</toast>`;
}

/** client-core knows what its own notices are about for as long as it runs. After a restart only the toast is left, so it says it too. */
export function launchArgument({ id, about }: Pick<ShellNotice, "id" | "about">): string {
  return `picky://notice?${new URLSearchParams({ id, ...(about.kind === "session" ? { session: about.sessionId } : about.kind === "inbox" ? { inbox: about.itemId } : about.kind === "meeting" ? { meeting: about.meetingId } : { remote: "1" }) }).toString()}`;
}

export function readLaunchArgument(argument: string): { noticeId: string; target: NoticeTarget } | undefined {
  if (!URL.canParse(argument)) return undefined;
  const { protocol, hostname, searchParams } = new URL(argument);
  const [noticeId, sessionId, itemId, meetingId] = ["id", "session", "inbox", "meeting"].map((name) => searchParams.get(name));
  if (protocol !== "picky:" || hostname !== "notice" || !noticeId) return undefined;
  if (sessionId) return { noticeId, target: { kind: "session", sessionId } };
  if (itemId) return { noticeId, target: { kind: "inbox", itemId } };
  if (searchParams.has("remote")) return { noticeId, target: { kind: "remote" } };
  return meetingId ? { noticeId, target: { kind: "meeting", meetingId } } : undefined;
}
