import { describe, expect, it } from "vitest";
import { windowsNpmCommand } from "./bundled-npm.js";

const node = "C:\\Program Files\\Picky\\runtime\\node.exe";
const bundled = "C:\\Program Files\\Picky\\runtime\\node_modules\\npm\\bin\\npm-cli.js";
const installed = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";

describe("windowsNpmCommand", () => {
  it("runs the npm script beside the running Node with that Node", () => {
    expect(windowsNpmCommand(node, { platform: "win32", fileExists: (file) => file === bundled, npmOnPath: () => undefined })).toEqual([node, bundled]);
  });

  it("falls back to the script behind the user's npm.cmd, never to npm.cmd itself", () => {
    const npmOnPath = () => "C:\\Program Files\\nodejs\\npm.cmd";
    expect(windowsNpmCommand(node, { platform: "win32", fileExists: (file) => file === installed, npmOnPath })).toEqual([node, installed]);
    expect(windowsNpmCommand(node, { platform: "win32", fileExists: () => false, npmOnPath })).toBeUndefined();
    expect(windowsNpmCommand(node, { platform: "win32", fileExists: () => false, npmOnPath: () => undefined })).toBeUndefined();
  });

  it("leaves POSIX to its own rule", () => {
    expect(windowsNpmCommand("/app/bin/node", { platform: "darwin", fileExists: () => true })).toBeUndefined();
  });
});
