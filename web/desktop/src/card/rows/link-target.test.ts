import { expect, it } from "vitest";
import { linkTarget } from "./link-target";

const file = (path: string) => ({ kind: "file", path });
const unresolved = (path: string) => ({ kind: "unresolved", path });

// parity: P01-072, P01-073
it("takes everything without a scheme for a path, a Windows drive as well", () => {
  for (const path of ["C:\\shop\\a.md", "c:/shop/a.md", "/tmp/a.md", "~/a.md", "docs/a.md", "./a.md", "../a.md", "README", "\\shop\\a.md"]) expect(linkTarget(path), path).toEqual(file(path));
  expect(linkTarget(" docs/a.md?raw#L3 ")).toEqual(file("docs/a.md"));
  for (const [written, path] of [["docs/a%20b.md", "docs/a b.md"], ["C:/My%20Docs/a%23b.md#part", "C:/My Docs/a#b.md"], ["100%.md", "100%.md"]]) expect(linkTarget(written!)).toEqual(file(path!));
});

// parity: P01-072
it("reads the path of a file address on this computer", () => {
  expect(linkTarget("file:///C:/shop/my%20a.md")).toEqual(file("C:/shop/my a.md"));
  expect(linkTarget("file://localhost/tmp/a.md#part")).toEqual(file("/tmp/a.md"));
  expect(linkTarget("FILE:///tmp/%ED%95%9C.md")).toEqual(file("/tmp/한.md"));
});

// parity: P01-075
it("names no place for another computer, a part of nothing, or an address that cannot be read", () => {
  for (const address of ["//server/share/a.md", "\\\\server\\share\\a.md", "file://server/share/a.md", "file:////server/share/a.md", "file:///%E0%A4%A", "#part", "?q"]) expect(linkTarget(address), address).toEqual(unresolved(address));
});

// parity: P01-070, P01-071
it("leaves web and mail addresses to their apps, picky's to Picky, and opens no other scheme", () => {
  for (const url of ["https://a.com/b", "HTTP://a.com", "mailto:a@b.com", "picky://hub/inbox"]) expect(linkTarget(url)).toEqual({ kind: "address", url });
  for (const address of ["javascript:alert(1)", "ms-msdt:/id", "vscode://file/a", "data:text/html,x", "a.ts:12", "  "]) expect(linkTarget(address), address).toBeUndefined();
});
