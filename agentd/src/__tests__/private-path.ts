/**
 * "Private to the user", asserted the way each system expresses it (audit TE-02).
 *
 * POSIX: mode 0600 for a file, 0700 for a folder. Windows has no such modes; there the path must lie in the user's profile, and its
 * access list, read with `icacls`, must allow nothing to a group that other users of the PC belong to.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { isInside } from "../platform/paths.js";

/** Everyone, Authenticated Users, Users, Guests, and Anonymous, in the two ways SDDL writes them. */
const SHARED_TRUSTEES = new Set(["WD", "S-1-1-0", "AU", "S-1-5-11", "BU", "S-1-5-32-545", "BG", "S-1-5-32-546", "AN", "S-1-5-7"]);

export function expectPrivateToUser(path: string): void {
  if (process.platform !== "win32") {
    const info = statSync(path);
    expect((info.mode & 0o777).toString(8)).toBe(info.isDirectory() ? "700" : "600");
    return;
  }
  expect(isInside(realpathSync.native(userInfo().homedir), realpathSync.native(path)), `${path} is in the user's profile`).toBe(true);
  const trustees = allowedTrustees(windowsAccessList(path));
  expect(trustees.length, `${path} has an access list`).toBeGreaterThan(0);
  expect(trustees.filter((trustee) => SHARED_TRUSTEES.has(trustee))).toEqual([]);
}

/** The access list as SDDL. `icacls /save` writes it with SIDs, where its normal output has localized account names. */
export function windowsAccessList(path: string): string {
  const folder = mkdtempSync(join(tmpdir(), "picky-acl-"));
  try {
    const file = join(folder, "acl.txt");
    execFileSync("icacls.exe", [path, "/save", file, "/q"], { stdio: "ignore", windowsHide: true });
    return readFileSync(file, "utf16le");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Who the list allows anything: the trustee of every `(A;flags;rights;;;trustee)`. */
export function allowedTrustees(sddl: string): string[] {
  return [...sddl.matchAll(/\(X?A;[^;)]*;[^;)]*;[^;)]*;[^;)]*;([^;)]+)/g)].map((match) => match[1]!);
}
