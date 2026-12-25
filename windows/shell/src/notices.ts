/**
 * System notifications. Each toast carries a `picky://notice` address as its launch argument, so a click also works after Picky was
 * closed: Windows starts it again and hands the argument over once. Titles and texts alone would come back without one.
 */
import type { ShellNotice } from "../../../web/client-core/src/shell/port";

/** What a toast is about, as an address the shell can open by itself. */
export type NoticeTarget = { kind: "pickle"; sessionId: string } | { kind: "hub"; url: string };

const escapeXml = (text: string): string =>
  // XML 1.0 has no way to write most control characters.
  text.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "").replace(/[&<>"']/g, (character) => `&#${character.codePointAt(0)!};`);

export function toastXml({ title, subtitle, body, silent }: ShellNotice, launch: string): string {
  const lines = [title, subtitle, body].filter((line): line is string => line !== undefined && line !== "");
  return `<toast launch="${escapeXml(launch)}"><visual><binding template="ToastGeneric">${lines.map((line) => `<text>${escapeXml(line)}</text>`).join("")}</binding></visual>`
    + `${silent ? '<audio silent="true"/>' : ""}</toast>`;
}

/**
 * client-core knows what its own notices are about for as long as it runs. After a restart only the toast is left, so the address says it
 * too, read from how client-core names a notice (web/client-core/src/desktop/banners.ts): a finished Pickle's by its completion, a
 * Pickle's own by `<session>:<what>`, mail by `inbox:<item>`.
 */
export function targetOf(noticeId: string, completions: ReadonlyArray<{ completionId: string; sessionId: string }>): NoticeTarget | undefined {
  const completed = completions.find(({ completionId }) => completionId === noticeId);
  if (completed) return { kind: "pickle", sessionId: completed.sessionId };
  if (noticeId.startsWith("inbox:")) return { kind: "hub", url: `picky://inbox/${encodeURIComponent(noticeId.slice("inbox:".length))}` };
  const session = /^(.+?):(?:failed$|waiting:)/.exec(noticeId)?.[1];
  return session === undefined ? undefined : { kind: "pickle", sessionId: session };
}

export function launchArgument(noticeId: string, target: NoticeTarget | undefined): string {
  const query = new URLSearchParams({ id: noticeId, ...(target?.kind === "pickle" ? { pickle: target.sessionId } : target ? { url: target.url } : {}) });
  return `picky://notice?${query.toString()}`;
}

export function readLaunchArgument(argument: string): { noticeId: string; target?: NoticeTarget } | undefined {
  if (!URL.canParse(argument)) return undefined;
  const { protocol, hostname, searchParams } = new URL(argument);
  const noticeId = searchParams.get("id");
  if (protocol !== "picky:" || hostname !== "notice" || !noticeId) return undefined;
  const [sessionId, url] = [searchParams.get("pickle"), searchParams.get("url")];
  if (sessionId) return { noticeId, target: { kind: "pickle", sessionId } };
  return { noticeId, ...(url ? { target: { kind: "hub", url } } : {}) };
}
