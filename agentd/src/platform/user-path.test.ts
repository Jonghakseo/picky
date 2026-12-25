import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { execFileSync } from "./spawn.js";
import { setOnUserPath, userCommandFolder } from "./user-path.js";

it("is a folder of the user's own on Windows, and none where another program installs the command", () => {
  expect(userCommandFolder("win32", { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" })).toBe("C:\\Users\\me\\AppData\\Local\\Programs\\picky-cli");
  expect([userCommandFolder("win32", {}), userCommandFolder("darwin", { LOCALAPPDATA: "C:\\x" })]).toEqual([undefined, undefined]);
});

it("hands the folder over apart from the script, whose text holds nothing of the user's", async () => {
  const folder = "C:\\Users\\김\\AppData & Co\\picky-cli";
  let asked: { args: string[]; input: string } | undefined;
  await setOnUserPath(folder, true, async ({ args }, input) => { asked = { args, input }; });
  expect(Buffer.from(asked!.input, "base64").toString("utf8")).toBe(folder);
  expect(asked!.args.join(" ")).not.toContain("김");
});

it.runIf(process.platform === "win32")("adds a folder once, keeps the entries as they are written, and takes only it out again", async () => {
  const read = (): string => {
    try {
      return /REG_(?:EXPAND_)?SZ\s+(.*)/.exec(execFileSync("reg.exe", ["query", "HKCU\\Environment", "/v", "Path"], { encoding: "utf8" }))?.[1]?.trim() ?? "";
    } catch {
      return "";
    }
  };
  const before = read();
  const folder = `C:\\picky-path-test-${randomUUID()}`;
  const entries = (value: string) => value.split(";").filter(Boolean);
  try {
    await setOnUserPath(folder, true);
    await setOnUserPath(folder, true);
    expect(entries(read())).toEqual([...entries(before), folder]);
  } finally {
    await setOnUserPath(folder, false);
  }
  expect(entries(read())).toEqual(entries(before));
}, 120_000);
