/**
 * Shares from another app (the manifest's `share_target`): which requests the service worker answers itself, what it
 * keeps on the device and for how long, and what the chosen room's composer gets. Only Cache Storage is faked; Node has
 * `Request`, `Response`, `File` and `FormData`.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { REMOTE_LIMITS, SHARE_TARGET_PATH } from "../../src/remote/constants";
import { parseLocation } from "./app/router";
import { sharedTextWithoutBidiControls, showingBidiControls, withoutBidiControls } from "./share-target";
import { SHARED_PHOTO_MAX_BYTES, SHARE_TTL_MS, deleteShare, keepSharePost, shareFromDevice, isShareTargetPost, loadShare, pruneShares, readSharedForm, saveShare, sharedDraft, shareScreenUrl } from "./share-target";

const ORIGIN = "https://picky.example";

class FakeCache {
  readonly entries = new Map<string, Response>();
  private key(request: RequestInfo | URL): string {
    return new URL(typeof request === "string" ? request : request instanceof URL ? request.href : request.url, ORIGIN).href;
  }
  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    this.entries.set(this.key(request), new Response(await response.blob(), { headers: response.headers }));
  }
  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    return this.entries.get(this.key(request))?.clone();
  }
  async keys(): Promise<Request[]> {
    return [...this.entries.keys()].map((url) => new Request(url));
  }
  async delete(request: RequestInfo | URL): Promise<boolean> {
    return this.entries.delete(this.key(request));
  }
}

function fakeStorage(): { storage: CacheStorage; cache: FakeCache } {
  const cache = new FakeCache();
  return { storage: { open: async () => cache } as unknown as CacheStorage, cache };
}

describe("which requests the service worker keeps for itself", () => {
  it("answers only a POST to the share target on this origin", () => {
    expect(isShareTargetPost("POST", `${ORIGIN}${SHARE_TARGET_PATH}`, ORIGIN)).toBe(true);
    expect(isShareTargetPost("GET", `${ORIGIN}${SHARE_TARGET_PATH}`, ORIGIN)).toBe(false);
    expect(isShareTargetPost("POST", `${ORIGIN}/api/uploads`, ORIGIN)).toBe(false);
    expect(isShareTargetPost("POST", `https://elsewhere.example${SHARE_TARGET_PATH}`, ORIGIN)).toBe(false);
  });

  it("tells a post from the share sheet from one that may be another page's form", () => {
    // The share sheet: no referrer, and `none` or no fetch metadata the worker can see.
    expect(shareFromDevice(null, "", ORIGIN)).toBe(true);
    expect(shareFromDevice("none", "", ORIGIN)).toBe(true);
    expect(shareFromDevice("same-origin", `${ORIGIN}/room/main`, ORIGIN)).toBe(true);
    // A page elsewhere submitting a form to this address.
    expect(shareFromDevice("cross-site", "", ORIGIN)).toBe(false);
    expect(shareFromDevice("same-site", "", ORIGIN)).toBe(false);
    expect(shareFromDevice(null, "https://evil.example/form", ORIGIN)).toBe(false);
    // An older service worker's refusal still reads as one (a page whose worker has not updated yet).
    expect(parseLocation("/share", "?refused=1").route).toEqual({ name: "share", problem: "refused" });
  });

  it.each([
    ["cross-site", "cross-site", true],
    ["same-site", "same-site", true],
    ["none", "none", false],
    ["same-origin", "same-origin", false],
    ["no header", undefined, false],
  ] as const)("keeps a %s post, marked when its origin is not confirmed", async (_name, site, unverified) => {
    const { storage } = fakeStorage();
    const form = new FormData();
    form.set("text", "공유한 글");
    const request = new Request(`${ORIGIN}${SHARE_TARGET_PATH}`, { method: "POST", body: form, ...(site ? { headers: { "sec-fetch-site": site } } : {}) });
    const id = await keepSharePost(storage, request, ORIGIN, "share-1", 1_000);
    expect(id).toBe("share-1");
    const kept = await loadShare(storage, "share-1", 1_000);
    expect(kept?.item.text).toBe("공유한 글");
    expect(kept?.item.unverified === true).toBe(unverified);
  });

  it("sends the app to the share screen, which the router reads back", () => {
    expect(parseLocation("/share", shareScreenUrl("abc").split("?")[1]).route).toEqual({ name: "share", id: "abc" });
    expect(parseLocation("/share", shareScreenUrl(undefined).split("?")[1]).route).toEqual({ name: "share", problem: "failed" });
    // What the gateway answers when a share reaches it instead (gateway/server.ts).
    expect(parseLocation("/share", "?missed=1").route).toEqual({ name: "share", problem: "missed" });
  });
});

describe("what is kept from a share", () => {
  it("keeps the text fields and up to the message's attachment count, leaving out empty and oversized files", () => {
    const form = new FormData();
    form.append("title", " A page ");
    form.append("text", "Look at this");
    form.append("url", "https://example.com/a");
    form.append("files", new File([], "empty.png", { type: "image/png" }));
    for (let index = 0; index < REMOTE_LIMITS.uploadsPerMessage + 2; index += 1) form.append("files", new File(["x"], `p${index}.png`, { type: "image/png" }));
    const read = readSharedForm(form);
    expect({ title: read.title, text: read.text, url: read.url }).toEqual({ title: "A page", text: "Look at this", url: "https://example.com/a" });
    expect(read.files).toHaveLength(REMOTE_LIMITS.uploadsPerMessage);
    expect(read.skipped).toBe(3);
  });

  it("keeps a camera photo over the upload limit for the composer to shrink, but not another file that large", () => {
    const big = (name: string, type: string, size: number): File => {
      const file = new File([], name, { type });
      Object.defineProperty(file, "size", { value: size });
      return file;
    };
    const form = new FormData();
    form.append("files", big("fold.jpg", "image/jpeg", REMOTE_LIMITS.uploadBytes + 5_000_000));
    form.append("files", big("scan.pdf", "application/pdf", REMOTE_LIMITS.uploadBytes + 1));
    form.append("files", big("huge.heic", "image/heic", SHARED_PHOTO_MAX_BYTES + 1));
    form.append("files", big("shot.png", "image/png", REMOTE_LIMITS.uploadBytes + 1));
    const read = readSharedForm(form);
    expect(read.files.map((file) => file.name)).toEqual(["fold.jpg"]);
    expect(read.skipped).toBe(3);
  });

  it("gives the share back with its files, and nothing once deleted", async () => {
    const { storage } = fakeStorage();
    const photo = new File([new Uint8Array([1, 2, 3])], "photo.jpg", { type: "image/jpeg" });
    await saveShare(storage, "s1", { title: "", text: "hi", url: "", files: [photo], skipped: 0 }, 1_000);

    const loaded = await loadShare(storage, "s1", 2_000);
    expect(loaded?.item.text).toBe("hi");
    expect(loaded?.files.map((file) => [file.name, file.type, file.size])).toEqual([["photo.jpg", "image/jpeg", 3]]);

    await deleteShare(storage, "s1");
    expect(await loadShare(storage, "s1", 2_000)).toBeUndefined();
  });

  it("drops a share nobody picked a room for after a short while, files included", async () => {
    const { storage, cache } = fakeStorage();
    await saveShare(storage, "old", { title: "", text: "old", url: "", files: [new File(["a"], "a.txt", { type: "text/plain" })], skipped: 0 }, 0);
    await saveShare(storage, "new", { title: "", text: "new", url: "", files: [], skipped: 0 }, SHARE_TTL_MS);

    await pruneShares(storage, SHARE_TTL_MS + 1);

    expect([...cache.entries.keys()].map((url) => new URL(url).pathname)).toEqual(["/__picky_share/new/meta"]);
    expect(await loadShare(storage, "old", SHARE_TTL_MS + 1)).toBeUndefined();
  });

  it("keeps the files of a share still being saved when another share sweeps", async () => {
    const { storage, cache } = fakeStorage();
    // A share whose files are written and whose record is not yet: what a second share's sweep can meet.
    await cache.put("/__picky_share/busy/file/0?t=1000", new Response("x"));
    await pruneShares(storage, 2_000);
    expect(cache.entries.size).toBe(1);
    await pruneShares(storage, 1_000 + SHARE_TTL_MS + 1);
    expect(cache.entries.size).toBe(0);
  });
});

describe("the composer text a share becomes", () => {
  it("is the text, with the title and the link only when the text does not hold them", () => {
    expect(sharedDraft("", { title: "Article", text: "Worth a read", url: "https://a.example/x" })).toBe("Article\nWorth a read\nhttps://a.example/x");
    // Android browsers often put the link in the text and the page title in the title.
    expect(sharedDraft("", { title: "Article", text: "Article https://a.example/x", url: "" })).toBe("Article https://a.example/x");
    expect(sharedDraft("", { title: "", text: "", url: "https://a.example/x" })).toBe("https://a.example/x");
  });

  it("goes after a draft the room already has", () => {
    expect(sharedDraft("half a thought  ", { title: "", text: "the rest", url: "" })).toBe("half a thought\nthe rest");
    expect(sharedDraft("keep me", { title: "", text: "", url: "" })).toBe("keep me");
  });
});

describe("the manifest", () => {
  const manifest = JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../public/manifest.webmanifest"), "utf8"),
  ) as {
    scope: string;
    lang: string;
    icons: Array<{ src: string }>;
    share_target: { action: string; method: string; enctype: string; params: { title: string; text: string; url: string; files: Array<{ name: string; accept: string[] }> } };
    shortcuts: Array<{ name: string; short_name?: string; url: string; icons: Array<{ src: string; sizes: string }> }>;
  };
  const publicDir = join(dirname(fileURLToPath(import.meta.url)), "../public");

  it("posts shares as multipart to the path the service worker answers, under the names it reads", () => {
    const target = manifest.share_target;
    expect(target.action).toBe(SHARE_TARGET_PATH);
    expect(target.action.startsWith(manifest.scope)).toBe(true);
    // Files can only be shared with POST and multipart/form-data.
    expect([target.method, target.enctype]).toEqual(["POST", "multipart/form-data"]);
    expect([target.params.title, target.params.text, target.params.url]).toEqual(["title", "text", "url"]);
    expect(target.params.files.map((entry) => entry.name)).toEqual(["files"]);
    for (const accept of target.params.files[0]!.accept) expect(accept).toMatch(/^(\.[a-z]+|[a-z]+\/(\*|[a-z.+-]+))$/);
  });

  it("opens the Picky room, the New Pickle sheet and quick capture from its shortcuts, with icons that exist", () => {
    expect(manifest.shortcuts.map((shortcut) => parseLocation(...(shortcut.url.split("?") as [string, string?])).route)).toEqual([
      { name: "room", roomId: "main" },
      { name: "rooms", newPickle: true },
      { name: "rooms", inbox: true },
    ]);
    for (const shortcut of manifest.shortcuts) {
      expect(shortcut.name.length).toBeGreaterThan(0);
      // Android shows the short name under the long press menu; it is cut past about a dozen characters.
      expect((shortcut.short_name ?? shortcut.name).length).toBeLessThanOrEqual(12);
      for (const icon of shortcut.icons) expect(() => readFileSync(join(publicDir, icon.src))).not.toThrow();
    }
  });
});

describe("direction controls in a share whose origin was not confirmed", () => {
  // "https://good.example/" with an RLO that would draw "elpmaxe.live" backwards after it.
  const tricky = "https://good.example/\u202Eelpmaxe.live\u202C and \u2066x\u2069 \u200Fy\u200E";

  it("shows each control as a mark and puts the text in without them", () => {
    expect(showingBidiControls(tricky)).toBe("https://good.example/⟨U+202E⟩elpmaxe.live⟨U+202C⟩ and ⟨U+2066⟩x⟨U+2069⟩ ⟨U+200F⟩y⟨U+200E⟩");
    expect(withoutBidiControls(tricky)).toBe("https://good.example/elpmaxe.live and x y");
    // What lands is what was shown, minus the marks.
    expect(showingBidiControls(tricky).replace(/⟨U\+[0-9A-F]{4}⟩/g, "")).toBe(withoutBidiControls(tricky));
  });

  it("leaves text without controls as it is, and strips every field of a share", () => {
    expect(showingBidiControls("안녕 hello")).toBe("안녕 hello");
    const item = sharedTextWithoutBidiControls({ title: "\u202Etitle", text: "a\u2067b", url: "https://x.example/\u200F" });
    expect(item).toEqual({ title: "title", text: "ab", url: "https://x.example/" });
    expect(sharedDraft("", item)).not.toMatch(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/);
  });
});
