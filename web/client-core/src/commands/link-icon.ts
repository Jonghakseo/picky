/**
 * The icon of a site a conversation links to (Picky/HUD/Conversation/PickyFaviconStore.swift). A page may not ask another site itself, and an
 * `<img>` would send cookies and follow redirects anywhere. Only `/favicon.ico` of the link's own origin is asked for, without credentials;
 * a redirect may not leave that origin. Each address is asked once in a run: one without an icon keeps the link symbol.
 */
import { z } from "zod";
import type { CommandArgs, CommandValue } from "../page/protocol";

const MAX_BYTES = 1_048_576;
const REQUEST_MS = 4_000;
const WHOLE_MS = 6_000;
const AT_ONCE = 4;
const MAX_REDIRECTS = 5;

export function iconAddress(link: string): URL | undefined {
  const url = URL.canParse(link) ? new URL(link) : undefined;
  return url && /^https?:$/.test(url.protocol) ? new URL("/favicon.ico", url.origin) : undefined;
}

/** By its first bytes: what a server says of its files is often wrong. */
function imageType(bytes: Uint8Array): string | undefined {
  const starts = (...head: number[]): boolean => head.every((byte, index) => bytes[index] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0, 0, 1, 0)) return "image/x-icon";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x52, 0x49, 0x46, 0x46) && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  return undefined;
}

async function load(address: URL, whole: AbortSignal): Promise<string | null> {
  let at = address;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(at, { redirect: "manual", credentials: "omit", signal: AbortSignal.any([whole, AbortSignal.timeout(REQUEST_MS)]) });
    const to = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (to !== null) {
      await response.body?.cancel();
      const next = URL.canParse(to, at.href) ? new URL(to, at) : undefined;
      if (next?.origin !== address.origin) return null;
      at = next;
      continue;
    }
    if (!response.ok || !response.body || Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) {
      await response.body?.cancel();
      return null;
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      size += part.value.length;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      parts.push(part.value);
    }
    const bytes = Buffer.concat(parts);
    const type = imageType(bytes);
    return type === undefined ? null : `data:${type};base64,${bytes.toString("base64")}`;
  }
  return null;
}

export class LinkIcons {
  private readonly held = new Map<string, Promise<string | null>>();
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  read(link: string): Promise<string | null> {
    const address = iconAddress(link);
    if (!address) return Promise.resolve(null);
    const known = this.held.get(address.href) ?? this.inTurn(() => load(address, AbortSignal.timeout(WHOLE_MS)).catch(() => null));
    this.held.set(address.href, known);
    return known;
  }

  private async inTurn<Value>(work: () => Promise<Value>): Promise<Value> {
    if (this.running >= AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    this.running += 1;
    try {
      return await work();
    } finally {
      this.running -= 1;
      this.waiting.shift()?.();
    }
  }
}

const icons = new LinkIcons();
export const LINK_ICON_ROWS = {
  "link.icon": {
    args: z.object({ url: z.string().max(4_096) }),
    run: async ({ url }: CommandArgs<"link.icon">): Promise<CommandValue<"link.icon">> => ({ icon: await icons.read(url) }),
  },
};
