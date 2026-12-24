import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { execFileSync, windowsSystemProgram } from "./spawn.js";
import { authenticodeCommand, parseAuthenticode, unzipCommand } from "./downloaded-program.js";

describe("parseAuthenticode", () => {
  it("reads the organization of a valid signer, whose name may hold a comma", () => {
    expect(parseAuthenticode(JSON.stringify({ Status: "Valid", Subject: 'CN="GitHub, Inc."\r\nO="GitHub, Inc."\r\nC=US\r\n' }))).toEqual({ valid: true, organization: "GitHub, Inc." });
    expect(parseAuthenticode(JSON.stringify({ Status: "Valid", Subject: "CN=GitHub, Inc.\nO=GitHub, Inc.\n" }))).toEqual({ valid: true, organization: "GitHub, Inc." });
  });

  it("names nobody for a file without a signature or with two organizations", () => {
    expect(parseAuthenticode('{"Status":"NotSigned","Subject":null}')).toEqual({ valid: false });
    expect(parseAuthenticode(JSON.stringify({ Status: "Valid", Subject: "O=GitHub, Inc.\nO=Other" }))).toEqual({ valid: true });
  });

  it("has no answer for anything else", () => {
    for (const output of ["", "Get-AuthenticodeSignature : not found", "null", "{}"]) expect(parseAuthenticode(output)).toBeUndefined();
  });
});

describe.runIf(process.platform === "win32")("the Windows tools themselves", () => {
  it("unpack a zip in a folder with a Korean name, and tell a signed program from an unsigned file", () => {
    const root = mkdtempSync(path.join(tmpdir(), "picky-\uD53C\uD074 "));
    try {
      const source = path.join(root, "bin");
      const destination = path.join(root, "out");
      mkdirSync(source);
      mkdirSync(destination);
      writeFileSync(path.join(source, "tool.exe"), "not a program");
      const zip = path.join(root, "tool.zip");
      execFileSync(windowsSystemProgram("tar.exe"), ["-a", "-cf", zip, "-C", root, "bin"]);
      const unzip = unzipCommand(zip, destination);
      execFileSync(unzip.command, unzip.args);

      const signatureOf = (file: string) => {
        const query = authenticodeCommand(file);
        return parseAuthenticode(execFileSync(query.command, query.args, { env: query.env, encoding: "utf8" }));
      };
      expect(signatureOf(path.join(destination, "bin", "tool.exe"))?.valid).toBe(false);
      expect(signatureOf(process.execPath)).toEqual({ valid: true, organization: "OpenJS Foundation" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
