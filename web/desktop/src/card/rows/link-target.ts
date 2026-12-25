/**
 * Where a link in a message leads (PickyMarkdownLinkHandler.swift, PickyMarkdownInlineTextView `systemOpenableLink`). Everything without a
 * scheme is a path there, also one that cannot be found: the click then says why. A Windows path starts like a scheme (`C:`), and a
 * network address is never opened, because asking its server for the file already tells it who asks.
 */
export type LinkTarget =
  /** The browser, the mail app, or for `picky:` Picky itself. */
  | { kind: "address"; url: string }
  | { kind: "file"; path: string }
  /** Names no file on this computer. */
  | { kind: "unresolved"; path: string };

const DRIVE = /^[a-z]:[\\/]/i;

/** Undefined for what no click opens: another scheme, or nothing. */
export function linkTarget(href: string): LinkTarget | undefined {
  const address = href.trim();
  if (address === "") return undefined;
  if (/^(?:https?:\/\/|picky:\/\/|mailto:)/i.test(address)) return { kind: "address", url: address };
  if (/^file:/i.test(address)) return fileOf(address);
  if (!DRIVE.test(address) && /^[a-z][a-z0-9+.-]*:/i.test(address)) return undefined;
  const path = decoded(address.split(/[?#]/, 1)[0]!);
  return path === "" || /^[\\/]{2}/.test(path) ? { kind: "unresolved", path: address } : { kind: "file", path };
}

/** A space is written `%20` in an address. A `%` that starts no such code is one of the name. */
function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function fileOf(address: string): LinkTarget {
  try {
    const { hostname, pathname } = new URL(address);
    const path = decodeURIComponent(pathname).replace(/^\/(?=[a-z]:[\\/])/i, "");
    if ((hostname === "" || hostname === "localhost") && !/^[\\/]{2}/.test(path) && path !== "/") return { kind: "file", path };
  } catch {
    // Not an address after all.
  }
  return { kind: "unresolved", path: address };
}
