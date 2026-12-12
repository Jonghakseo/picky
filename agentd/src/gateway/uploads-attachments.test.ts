/**
 * What the phone's composer may attach (`POST /api/uploads`), over a real socket: images, PDFs and text files are
 * kept by what their bytes are, anything else is refused with a reason the phone can show, every kind has its own
 * size limit, names cannot say a file is a program, and nothing saved can run. A messenger photo keeps the old rule.
 * Also the share target's answer when a share reaches the gateway instead of the phone's service worker.
 */
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REMOTE_LIMITS, SHARE_TARGET_PATH } from "../remote/constants.js";
import { parseGatewayConfig } from "./config.js";
import { GatewayServer } from "./server.js";
import { classifyAttachment, sanitizeUploadName, UploadRejected } from "./uploads.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PDF = Buffer.from("%PDF-1.7\n1 0 obj << >> endobj\n%%EOF\n", "latin1");
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00]);
const MACH_O = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01, 0x03, 0x00, 0x00, 0x00]);

let gateway: GatewayServer;
let supportDir: string;
let origin = "";
let cookie = "";

beforeAll(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-upload-kinds-"));
  gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: {
        PICKY_GATEWAY_PORT: "0",
        PICKY_GATEWAY_HUB_TOKEN: "hub-token",
        PICKY_APP_SUPPORT_DIR: supportDir,
        PICKY_GATEWAY_WEB_ROOT: join(supportDir, "web"),
      },
      entryDir: join(supportDir, "dist", "gateway"),
    }),
  });
  origin = `http://127.0.0.1:${await gateway.start()}`;
  const { token } = await gateway.core.devices.add("test phone");
  cookie = `picky_remote=${token}`;
});

afterAll(async () => {
  await gateway?.stop();
  await rm(supportDir, { recursive: true, force: true });
});

async function upload(bytes: Buffer, name: string, type = "application/octet-stream"): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${origin}/api/uploads`, {
    method: "POST",
    headers: { cookie, origin, "content-type": type, "x-file-name": name },
    body: new Uint8Array(bytes),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("attachments from the phone", () => {
  it("keeps a PDF, a Markdown note, a log with colour codes, JSON and CSV, named as sent", async () => {
    const cases: Array<[Buffer, string, string]> = [
      [PDF, "invoice.pdf", "application/pdf"],
      [Buffer.from("# 회의록\n\n- 결정 사항\n", "utf8"), "notes.md", "text/markdown"],
      [Buffer.from("\u001b[32mok\u001b[0m build passed\n".repeat(20), "utf8"), "build.log", "text/plain"],
      [Buffer.from('{"a": 1}\n', "utf8"), "data.json", "application/json"],
      [Buffer.from("name,count\na,1\n", "utf8"), "rows.csv", "text/csv"],
      [Buffer.from("export const x = 1;\n", "utf8"), "index.ts", "text/plain"],
    ];
    for (const [bytes, name, mime] of cases) {
      const { status, body } = await upload(bytes, name);
      expect({ name, status, mime: body.mime, saved: body.name }).toEqual({ name, status: 200, mime, saved: name });
      const path = await gateway.core.uploads.pathFor(String(body.uploadId));
      // Owner read and write only: nothing uploaded can be run.
      expect(((await stat(path!)).mode & 0o777).toString(8)).toBe("600");
    }
  });

  it("reads the name the phone percent-encodes", async () => {
    const { body } = await upload(Buffer.from("hello\n"), encodeURIComponent("meeting notes.md"));
    expect(body.name).toBe("meeting notes.md");
  });

  it("goes by the bytes, not the name or the declared type", async () => {
    const pdfAsText = await upload(PDF, "scan.txt", "text/plain");
    expect(pdfAsText).toMatchObject({ status: 200, body: { mime: "application/pdf", name: "scan.txt.pdf" } });
    const imageAsPdf = await upload(PNG, "photo.pdf", "application/pdf");
    expect(imageAsPdf).toMatchObject({ status: 200, body: { mime: "image/png" } });
  });

  it("refuses archives, programs and other binary files, saying why", async () => {
    for (const [bytes, name] of [[ZIP, "project.zip"], [MACH_O, "tool"], [Buffer.from([0xff, 0xfe, 0x00, 0x41]), "utf16.txt"]] as const) {
      const { status, body } = await upload(bytes, name);
      expect({ name, status, code: (body.error as { code?: string })?.code }).toEqual({ name, status: 415, code: "unsupported" });
    }
  });

  it("refuses text that decodes but is mostly control characters", () => {
    const noisy = Buffer.from(Array.from({ length: 200 }, (_, index) => (index % 10 === 0 ? 0x01 : 0x41)));
    expect(classifyAttachment(noisy, "data.txt")).toEqual({ ok: false, reason: "unsupported" });
    expect(classifyAttachment(Buffer.alloc(0), "empty.txt")).toEqual({ ok: false, reason: "unsupported" });
  });

  it("holds a text file to its own, smaller limit", async () => {
    const big = Buffer.alloc(REMOTE_LIMITS.uploadTextBytes + 1, 0x61);
    const { status, body } = await upload(big, "huge.log");
    expect({ status, code: (body.error as { code?: string })?.code }).toEqual({ status: 413, code: "tooLarge" });
    expect(classifyAttachment(Buffer.alloc(REMOTE_LIMITS.uploadTextBytes, 0x61), "max.log")).toMatchObject({ ok: true, kind: "text" });
  });

  it("never names a saved file like a program or an archive, and drops any folder in the name", () => {
    expect(sanitizeUploadName("../../evil.exe", "text/plain", "text")).toBe("evil.exe.txt");
    expect(sanitizeUploadName("backup.zip", "text/plain", "text")).toBe("backup.zip.txt");
    expect(sanitizeUploadName("Makefile", "text/plain", "text")).toBe("Makefile");
    expect(sanitizeUploadName(".bashrc", "text/plain", "text")).toBe("bashrc");
    expect(sanitizeUploadName("", "application/pdf", "pdf")).toBe("document.pdf");
    expect(sanitizeUploadName("", "text/plain", "text")).toBe("text.txt");
  });

  it("keeps a messenger channel's photos to images", async () => {
    await expect(gateway.core.uploads.save(PDF, "doc.pdf", "application/pdf")).rejects.toBeInstanceOf(UploadRejected);
    await expect(gateway.core.uploads.save(PNG, "photo.png", "image/png")).resolves.toMatchObject({ mime: "image/png" });
  });
});

describe("a share that reaches the gateway", () => {
  it("sends the app to the share screen to say it was missed, without needing a cookie or reading the body", async () => {
    const form = new FormData();
    form.append("text", "hello");
    const response = await fetch(`${origin}${SHARE_TARGET_PATH}`, { method: "POST", body: form, redirect: "manual" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/share?missed=1");
  });
});
