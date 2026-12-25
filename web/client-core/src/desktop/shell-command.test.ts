/** The `picky` command on disk (`PickyTests/ShellCommandInstallerTests.swift`). The files are Windows', and this system's Node runs them too. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { fakeHost, run, startCore } from "../testing/core-page";
import { until } from "../testing/fake-host";
import { ShellCommand, type ShellCommandOptions } from "./shell-command";

const cleanups: string[] = [];
afterEach(async () => { for (const folder of cleanups.splice(0)) await rm(folder, { recursive: true, force: true }); });

async function place() {
  const root = await mkdtemp(join(tmpdir(), "picky it's-"));
  cleanups.push(root);
  const onPath: Array<[string, boolean]> = [];
  const app = async (name: string, says = name): Promise<string> => {
    const agentdRoot = join(root, name, "resources", "runtime", "agentd");
    await mkdir(join(agentdRoot, "dist"), { recursive: true });
    await writeFile(join(agentdRoot, "package.json"), '{ "type": "module" }');
    await writeFile(join(agentdRoot, "dist", "cli.js"), `console.log(JSON.stringify([${JSON.stringify(says)}, ...process.argv.slice(2)])); process.exitCode = 3;`);
    return agentdRoot;
  };
  const folder = join(root, "commands");
  const command = (agentdRoot: string, more: Partial<ShellCommandOptions> = {}) => new ShellCommand({ folder, agentdRoot, supportDir: join(root, "support"), setOnPath: async (at, isOn) => { onPath.push([at, isOn]); }, ...more });
  return { root, folder, onPath, app, command, path: join(folder, "picky.cmd") };
}

/** Its exit code and what it printed, as a terminal would start it. */
async function started(folder: string, args: string[], environment: NodeJS.ProcessEnv = {}) {
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [join(folder, "picky.mjs"), ...args], { env: { ...process.env, ...environment } });
    return { code: 0, stdout, stderr: "" };
  } catch (error) {
    return error as { code: number; stdout: string; stderr: string };
  }
}

describe("the picky command", () => {
  // parity: P20-123, P20-124
  it("runs this Picky's CLI on this Picky's Node, whatever is in the path, and what a developer names instead", async () => {
    const at = await place();
    const mine = await at.app("My Picky");
    expect(await at.command(`${mine}/`).install()).toEqual({ path: at.path });
    expect(at.command(mine).state()).toEqual({ status: "current", path: at.path });
    expect((await readFile(at.path, "utf8"))).toContain(process.execPath);
    const ran = await started(at.folder, ["say", "two words", "it's \"quoted\""]);
    expect([ran.code, JSON.parse(ran.stdout)]).toEqual([3, ["My Picky", "say", "two words", "it's \"quoted\""]]);
    const other = await at.app("Checkout");
    expect(JSON.parse((await started(at.folder, ["x"], { PICKY_AGENTD_ROOT_OVERRIDE: other })).stdout)).toEqual(["Checkout", "x"]);
    const missing = await started(at.folder, ["x"], { PICKY_NODE_OVERRIDE: join(at.root, "no-node") });
    expect([missing.code, missing.stderr]).toEqual([127, expect.stringContaining("no-node")]);
  });

  // parity: P20-112, P20-113
  it("appears by itself at the first start, and never again once the user removed it", async () => {
    const at = await place();
    const mine = await at.app("Picky");
    await at.command(mine).installAtStart();
    expect([at.command(mine).state().status, at.onPath]).toEqual(["current", [[at.folder, true]]]);
    await at.command(mine).uninstall();
    expect([existsSync(at.folder), at.onPath.at(-1)]).toEqual([false, [at.folder, false]]);
    await at.command(mine).installAtStart();
    expect(at.command(mine).state().status).toBe("notInstalled");
    await at.command(mine).install();
    await rm(at.folder, { recursive: true });
    await at.command(mine).installAtStart();
    expect(at.command(mine).state().status).toBe("current");
  });

  // parity: P20-113, P20-116, P20-117
  it("of another Picky is left alone at the start and replaced on request; a file of somebody else's is never touched", async () => {
    const at = await place();
    const [mine, other] = [await at.app("Picky"), await at.app("Other")];
    await at.command(other).install();
    await at.command(mine).installAtStart();
    expect(at.command(mine).state()).toEqual({ status: "stale", path: at.path, app: join(at.root, "Other") });
    await at.command(mine).install();
    expect(at.command(mine).state().status).toBe("current");
    await rm(at.folder, { recursive: true });
    await mkdir(at.folder);
    await writeFile(at.path, "@echo mine");
    await at.command(mine).installAtStart();
    expect(at.command(mine).state()).toEqual({ status: "foreign", path: at.path });
    await expect(at.command(mine).install()).rejects.toMatchObject({ code: "shellCommandForeign" });
    await expect(at.command(mine).uninstall()).rejects.toMatchObject({ code: "shellCommandForeign" });
    expect([await readdir(at.folder), await readFile(at.path, "utf8")]).toEqual([["picky.cmd"], "@echo mine"]);
  });

  // parity: P20-121
  it("says why it could not be installed or removed, and removes nothing quietly", async () => {
    const at = await place();
    const mine = await at.app("Picky");
    const lacking = join(at.root, "Empty");
    await expect(at.command(lacking).install()).rejects.toMatchObject({ code: "shellCommandMissing", message: join(lacking, "dist", "cli.js") });
    await at.command(lacking).installAtStart();
    expect(at.command(mine).state().status).toBe("notInstalled");
    await expect(at.command(mine).uninstall()).resolves.toEqual({ path: at.path });
    const denied = { setOnPath: async () => { throw new Error("Access is denied."); } };
    await expect(at.command(mine, denied).install()).rejects.toMatchObject({ code: "shellCommandWrite", message: "Access is denied." });
    await expect(at.command(mine, denied).uninstall()).rejects.toMatchObject({ code: "shellCommandRemove", message: "Access is denied." });
  });

  // parity: P20-119
  it("is a topic that changes with it, and is not offered by a client that may not install it", async () => {
    const at = await place();
    const host = await fakeHost();
    const page = startCore(host, { shellCommand: at.command(await at.app("Picky")) });
    page.client.subscribe("shellCommand", () => {});
    await until("the state is there", () => page.client.state("shellCommand")?.status === "notInstalled");
    await run(page, "shellCommand.install", {});
    expect(page.client.state("shellCommand")?.status).toBe("current");
    await run(page, "shellCommand.uninstall", {});
    expect(page.client.state("shellCommand")?.status).toBe("notInstalled");
    const plain = startCore(host);
    plain.client.subscribe("shellCommand", () => {});
    await until("it says so", () => plain.client.state("shellCommand")?.status === "unavailable");
    expect(await plain.client.command("shellCommand.install", {})).toMatchObject({ ok: false, error: { code: "noShell" } });
  });
});
