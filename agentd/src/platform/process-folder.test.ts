import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { neutralProcessFolder, presentProcessFolder, type ProcessFolderHost } from "./process-folder.js";

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), "picky-process-folder-")); });
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

describe("neutralProcessFolder", () => {
  it("is Picky's support folder on Windows, where the drive's root can be written to, and the root elsewhere", () => {
    expect(neutralProcessFolder("C:\\work\\app", "win32", { PICKY_APP_SUPPORT_DIR: "D:\\Picky" })).toBe("D:\\Picky");
    expect(neutralProcessFolder("C:\\work\\app", "win32", { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" })).toBe("C:\\Users\\me\\AppData\\Local\\Picky");
    expect(neutralProcessFolder("/work/app", "darwin", { PICKY_APP_SUPPORT_DIR: "/support" })).toBe("/");
  });
});

describe("presentProcessFolder", () => {
  function fakeProcess() {
    let standing = "/start";
    const host: ProcessFolderHost = { cwd: () => standing, chdir: (folder) => { standing = folder; } };
    return { host, standing: () => standing };
  }

  it("stands in the neutral folder and answers the session's", () => {
    const { host, standing } = fakeProcess();
    const session = path.join(root, "session"); const other = path.join(root, "other"); const neutral = path.join(root, "support");
    mkdirSync(session); mkdirSync(other);

    presentProcessFolder(session, neutral, host);
    expect([standing(), host.cwd()]).toEqual([neutral, session]);
    expect(existsSync(neutral)).toBe(true);

    presentProcessFolder(other, neutral, host);
    expect([standing(), host.cwd()]).toEqual([neutral, other]);
  });

  it("refuses a folder that is not there as chdir does, and answers where a later chdir went", () => {
    const { host } = fakeProcess();
    const session = path.join(root, "session"); mkdirSync(session);
    const file = path.join(root, "file"); writeFileSync(file, "");

    expect(() => presentProcessFolder(path.join(root, "gone"), root, host)).toThrow(expect.objectContaining({ code: "ENOENT" }));
    expect(() => presentProcessFolder(file, root, host)).toThrow(expect.objectContaining({ code: "ENOTDIR" }));
    expect(host.cwd()).toBe("/start");

    presentProcessFolder(session, root, host);
    host.chdir("/elsewhere");
    expect(host.cwd()).toBe("/elsewhere");
  });

  it.runIf(process.platform === "win32")("lets the folder be deleted while a real process works for it, with every way of asking right", () => {
    const session = path.join(root, "session"); mkdirSync(session);
    const module = new URL("./process-folder.ts", import.meta.url).href;
    const tsx = import.meta.resolve("tsx");
    const output = execFileSync(process.execPath, ["--import", tsx, "--input-type=module", "-e", `
      import { rmdirSync, existsSync } from "node:fs";
      import { cwd } from "node:process";
      import path from "node:path";
      const { presentProcessFolder } = await import(${JSON.stringify(module)});
      const session = ${JSON.stringify(session)};
      presentProcessFolder(session, ${JSON.stringify(path.join(root, "support"))});
      const answers = [process.cwd(), cwd(), path.resolve("a.txt"), path.resolve()];
      rmdirSync(session);
      console.log(JSON.stringify({ answers, left: existsSync(session) }));
    `], { cwd: tmpdir(), encoding: "utf8" }); // Not the session's folder: tsx starts esbuild there, which would hold it.
    expect(JSON.parse(output)).toEqual({ answers: [session, session, path.join(session, "a.txt"), session], left: false });
  }, 30_000);
});
