/**
 * What the phone's composer may attach (`POST /api/uploads`), over a real socket: images, PDFs and text files are
 * kept by what their bytes are, anything else is refused with a reason the phone can show, every kind has its own
 * size limit, names cannot say a file is a program, and nothing saved can run. A messenger photo keeps the old rule.
 * Also the share target's answer when a share reaches the gateway instead of the phone's service worker.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectPrivateToUser } from "../__tests__/private-path.js";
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
      expectPrivateToUser(path!);
    }
  });

  it("reads the name the phone percent-encodes", async () => {
    const { body } = await upload(Buffer.from("hello\n"), encodeURIComponent("meeting notes.md"));
    expect(body.name).toBe("meeting notes.md");
  });

  it("goes by the bytes, not the name or the declared type", async () => {
    const pdfAsText = await upload(PDF, "scan.txt", "text/plain");
    expect(pdfAsText).toMatchObject({ status: 200, body: { mime: "application/pdf", name: "scan.pdf" } });
    // The extension follows what the bytes are, so the agent and Finder are not misled by the name.
    const imageAsPdf = await upload(PNG, "photo.pdf", "application/pdf");
    expect(imageAsPdf).toMatchObject({ status: 200, body: { mime: "image/png", name: "photo.png" } });
    const textAsPdf = await upload(Buffer.from("plain words\n"), "a.pdf", "application/pdf");
    expect(textAsPdf).toMatchObject({ status: 200, body: { mime: "text/plain", name: "a.txt" } });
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

  it("keeps Korean and other scripts, NFC, and drops control characters", () => {
    expect(sanitizeUploadName("회의록.pdf", "application/pdf", "pdf")).toBe("회의록.pdf");
    // A name typed on a Mac arrives decomposed (NFD); it is saved composed, as the agent and the Mac show it.
    expect(sanitizeUploadName("회의록.md".normalize("NFD"), "text/markdown", "text")).toBe("회의록.md");
    expect(sanitizeUploadName("café notes.txt".normalize("NFD"), "text/plain", "text")).toBe("café notes.txt");
    expect(sanitizeUploadName("bad\u0000na\u202eme.txt", "text/plain", "text")).toBe("badname.txt");
    expect(sanitizeUploadName("a:b*c?.log", "text/plain", "text")).toBe("a_b_c_.log");
    expect(sanitizeUploadName("..", "text/plain", "text")).toBe("text.txt");
    expect(sanitizeUploadName(`${"가".repeat(200)}.pdf`, "application/pdf", "pdf")).toBe(`${"가".repeat(76)}.pdf`);
  });

  it("keeps a messenger photo's name when it matches the photo", () => {
    expect(sanitizeUploadName("file_7.jpg", "image/jpeg")).toBe("file_7.jpg");
    expect(sanitizeUploadName("IMG_1.JPEG", "image/jpeg")).toBe("IMG_1.JPEG");
    expect(sanitizeUploadName(undefined, "image/png")).toBe("image.png");
  });

  it("never names a saved file like a program or an archive, and drops any folder in the name", () => {
    expect(sanitizeUploadName("../../evil.exe", "text/plain", "text")).toBe("evil.exe.txt");
    expect(sanitizeUploadName("backup.zip", "text/plain", "text")).toBe("backup.zip.txt");
    for (const extension of ["terminal", "webloc", "inetloc", "fileloc", "applescript", "command", "tool", "workflow"]) {
      expect(sanitizeUploadName(`open.${extension}`, "text/plain", "text")).toBe(`open.${extension}.txt`);
    }
    expect(sanitizeUploadName("Makefile", "text/plain", "text")).toBe("Makefile");
    expect(sanitizeUploadName(".bashrc", "text/plain", "text")).toBe("bashrc");
    expect(sanitizeUploadName("", "application/pdf", "pdf")).toBe("document.pdf");
    expect(sanitizeUploadName("", "text/plain", "text")).toBe("text.txt");
    // Windows would write `nul.txt` to a device and drop a trailing dot; a Mac keeps the name.
    expect(sanitizeUploadName("nul.txt", "text/plain", "text", "win32")).toBe("_nul.txt");
    expect(sanitizeUploadName(`${"a".repeat(79)} notes`, "text/plain", "text", "win32")).toBe("a".repeat(79));
    expect(sanitizeUploadName("nul.txt", "text/plain", "text", "darwin")).toBe("nul.txt");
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
