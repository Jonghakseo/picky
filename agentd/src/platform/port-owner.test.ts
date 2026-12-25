import { createServer } from "node:net";
import { expect, it } from "vitest";
import { findPortOwner, type PortOwnerRunner } from "./port-owner.js";

/** A Korean Windows, whose console names the state in its own words. */
const NETSTAT = [
  "", "활성 연결", "", "  프로토콜  로컬 주소              외부 주소              상태            PID",
  "  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1040",
  "  TCP    127.0.0.1:17631        127.0.0.1:50211        ESTABLISHED     77",
  "  TCP    127.0.0.1:117631       0.0.0.0:0              LISTENING       78",
  "  TCP    127.0.0.1:17631        0.0.0.0:0              LISTENING       4242",
  "  TCP    0.0.0.0:80             0.0.0.0:0              LISTENING       4", "",
].join("\r\n");
const windows = (name: string): PortOwnerRunner => async (file) => (file.endsWith("netstat.exe") ? NETSTAT : Buffer.from(name).toString("base64"));

// parity: P19-004, P19-005
it("names the program that listens on a port of Windows, and nobody where there is no useful name", async () => {
  expect(await findPortOwner(17631, { platform: "win32", run: windows("한글 앱") })).toEqual({ pid: 4242, name: "한글 앱" });
  const nobody = [
    findPortOwner(17631, { platform: "win32", run: windows("") }), findPortOwner(80, { platform: "win32", run: windows("System") }), findPortOwner(9, { platform: "win32", run: windows("x") }),
    findPortOwner(17631, { platform: "win32", run: async () => { throw new Error("access denied"); } }),
  ];
  expect(await Promise.all(nobody)).toEqual([undefined, undefined, undefined, undefined]);
});

it("finds this very process on the system the test runs on", async () => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const owner = await findPortOwner((server.address() as { port: number }).port);
    expect(owner?.pid).toBe(process.pid);
    expect(owner!.name).toMatch(/node/i);
  } finally {
    server.close();
  }
}, 40_000);
