import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { PickyAgentSession } from "@src/protocol";
import type { InProcessPage } from "./bridge/in-process";
import { MAX_FILE_PART_BYTES } from "./files";
import { fakeHost, listed, run, settled, startCore, testFolder } from "./testing/core-page";
import { until, type FakeHost } from "./testing/fake-host";

const AT = "2026-12-01T00:00:00.000Z";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2 * MAX_FILE_PART_BYTES, 7)]);
let folder: string;

beforeEach(async () => {
  folder = await testFolder("picky-files-");
  await writeFile(join(folder, "shown.png"), PNG);
  await writeFile(join(folder, "secret.txt"), "never mentioned");
});

async function pickle(session: Partial<PickyAgentSession>): Promise<{ host: FakeHost; page: InProcessPage }> {
  const host = await fakeHost();
  host.add({ id: "a", cwd: folder, ...session });
  const page = startCore(host);
  await listed(page);
  return { host, page };
}

const describeFile = (page: InProcessPage, path: string, sessionId = "a") => page.client.command("file.describe", { sessionId, path });

describe("files a conversation names", () => {
  // parity: P01-073, P23-051, P22-141
  it("opens an image a tool read, a linked file, an artifact and a changed file, and nothing else", async () => {
    for (const name of ["linked.md", "report.html", "changed.ts"]) await writeFile(join(folder, name), `# ${name}`);
    const { page } = await pickle({
      messages: [
        { id: "m1", kind: "agent_text", createdAt: AT, text: "See [the plan](linked.md)." },
        { id: "m2", kind: "system", createdAt: AT, toolImage: { toolName: "read", path: join(folder, "shown.png"), mimeType: "image/png" } },
      ],
      artifacts: [{ id: "r", kind: "report", title: "Report", path: join(folder, "report.html"), updatedAt: AT }],
      changedFiles: [{ path: "changed.ts", status: "M" }],
    });
    expect(await describeFile(page, join(folder, "shown.png"))).toMatchObject({ ok: true, value: { kind: "image", mime: "image/png", name: "shown.png", size: PNG.length } });
    expect(await describeFile(page, "linked.md")).toMatchObject({ ok: true, value: { kind: "markdown", name: "linked.md", text: "# linked.md", truncated: false } });
    expect(await describeFile(page, join(folder, "report.html"))).toMatchObject({ ok: true, value: { kind: "html" } });
    expect(await describeFile(page, "changed.ts")).toMatchObject({ ok: true, value: { kind: "text" } });
    for (const path of ["secret.txt", join(folder, "secret.txt"), join(folder, "sub", "..", "secret.txt"), folder]) {
      expect(await describeFile(page, path)).toMatchObject({ ok: false, error: { code: "notReferenced" } });
    }
    expect(await run(page, "file.exist", { sessionId: "a", paths: ["linked.md", "changed.ts", "secret.txt", "missing.txt"] })).toEqual({ exist: { "linked.md": true, "changed.ts": true, "secret.txt": false, "missing.txt": false } });
    expect(await describeFile(page, "missing.txt")).toMatchObject({ ok: false, error: { code: "notFound" } });
    expect(await describeFile(page, "linked.md", "another")).toMatchObject({ ok: false, error: { code: "notFound" } });
  });

  // parity: P01-185
  it("says how large a picture is before any of it is read", async () => {
    await writeFile(join(folder, "sized.png"), Buffer.concat([PNG.subarray(0, 8), Buffer.from([0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from([0, 0, 4, 0x60, 0, 0, 2, 0xbc])]));
    const { page } = await pickle({ messages: [{ id: "m", kind: "agent_text", createdAt: AT, text: "[a](sized.png)" }] });
    expect(await describeFile(page, "sized.png")).toMatchObject({ ok: true, value: { mime: "image/png", pixels: { width: 1120, height: 700 } } });
  });

  // parity: P01-073
  it("opens a file whose name has a space, linked with %20", async () => {
    await writeFile(join(folder, "my plan.md"), "# plan");
    const { page } = await pickle({ messages: [{ id: "m", kind: "agent_text", createdAt: AT, text: "[plan](my%20plan.md)" }] });
    expect(await describeFile(page, "my plan.md")).toMatchObject({ ok: true, value: { name: "my plan.md" } });
  });

  it("is not fooled by a link planted beside a named file", async () => {
    await mkdir(join(folder, "elsewhere"));
    await writeFile(join(folder, "elsewhere", "private.txt"), "private");
    // A junction needs no rights on Windows.
    await symlink(join(folder, "elsewhere"), join(folder, "docs"), "junction");
    const { page } = await pickle({ messages: [{ id: "m", kind: "agent_text", createdAt: AT, text: "[a](shown.png)" }] });
    expect(await describeFile(page, "docs/private.txt")).toMatchObject({ ok: false, error: { code: "notReferenced" } });
  });

  it("hands a large file out in parts of one version", async () => {
    const { page } = await pickle({ artifacts: [{ id: "i", kind: "image", title: "i", path: join(folder, "shown.png"), updatedAt: AT }] });
    const { fileId } = await run(page, "file.describe", { sessionId: "a", path: join(folder, "shown.png") });
    const parts: Buffer[] = [];
    for (let offset: number | null = 0; offset !== null;) {
      const part: { base64: string; next: number | null } = await run(page, "file.read", { fileId, offset });
      parts.push(Buffer.from(part.base64, "base64"));
      offset = part.next;
    }
    expect(parts).toHaveLength(3);
    expect(Buffer.concat(parts).equals(PNG)).toBe(true);
    await writeFile(join(folder, "shown.png"), "another picture");
    expect(await page.client.command("file.read", { fileId, offset: 0 })).toMatchObject({ ok: false, error: { code: "fileChanged" } });
    expect(await page.client.command("file.read", { fileId: "guess", offset: 0 })).toMatchObject({ ok: false, error: { code: "notFound" } });
  });

  it("closes a file again when the conversation no longer names it", async () => {
    const { host, page } = await pickle({ artifacts: [{ id: "i", kind: "image", title: "i", path: join(folder, "shown.png"), updatedAt: AT }] });
    const { fileId } = await run(page, "file.describe", { sessionId: "a", path: join(folder, "shown.png") });
    host.commit("a", [{ type: "artifactsSet", artifacts: [] }]);
    await settled(page);
    expect(await page.client.command("file.read", { fileId, offset: 0 })).toMatchObject({ ok: false, error: { code: "notReferenced" } });
  });

  it("opens what the main conversation shows, and forgets it with a new one", async () => {
    const { host, page } = await pickle({});
    host.broadcast({ type: "mainActivityUpdated", activity: { kind: "tool", toolName: "read", imagePath: join(folder, "shown.png") } });
    host.broadcast({ type: "mainActivityUpdated" });
    await until("the image is known", () => page.client.state("main")?.activity === null);
    await settled(page);
    expect(await describeFile(page, join(folder, "shown.png"), "main")).toMatchObject({ ok: true, value: { kind: "image" } });
    await run(page, "main.new", {});
    expect(await describeFile(page, join(folder, "shown.png"), "main")).toMatchObject({ ok: false });
  });
});
