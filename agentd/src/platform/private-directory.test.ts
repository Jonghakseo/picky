import { describe, expect, it } from "vitest";
import { restrictDirectoryToUser } from "./private-directory.js";

const USER = "S-1-5-21-1004336348-1177238915-682003330-1001";

function windows(whoami = `"pc\\nookpi","${USER}"\r\n`) {
  const runs: Array<{ file: string; args: readonly string[] }> = [];
  return {
    runs,
    options: {
      platform: "win32" as const,
      profile: () => "C:\\Users\\nookpi",
      realpath: async (path: string) => path,
      run: async (file: string, args: readonly string[]) => {
        runs.push({ file, args });
        return file.endsWith("whoami.exe") ? whoami : "";
      },
    },
  };
}

describe("restricting a folder to its user", () => {
  it("leaves a folder in the user's profile alone: its inherited access list is already private", async () => {
    const { runs, options } = windows();
    await restrictDirectoryToUser("c:\\users\\Nookpi\\AppData\\Local\\Picky", options);
    expect(runs).toEqual([]);
  });

  it("replaces the inherited access list elsewhere with the user, SYSTEM, and Administrators, all by SID", async () => {
    const { runs, options } = windows();
    await restrictDirectoryToUser("C:\\picky-test", options);
    expect(runs.at(-1)?.file).toMatch(/\\System32\\icacls\.exe$/);
    expect(runs.at(-1)?.args).toEqual([
      "C:\\picky-test", "/inheritance:r", "/grant:r", `*${USER}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "/q",
    ]);
  });

  it("changes nothing when it cannot tell who the user is, since that would lock the user out", async () => {
    const { runs, options } = windows("");
    await expect(restrictDirectoryToUser("D:\\picky", options)).rejects.toThrow(/SID/);
    expect(runs.some(({ file }) => file.endsWith("icacls.exe"))).toBe(false);
  });

  it("runs nothing on macOS, where the file modes do this", async () => {
    const { runs, options } = windows();
    await restrictDirectoryToUser("/tmp/picky", { ...options, platform: "darwin" });
    expect(runs).toEqual([]);
  });
});
