import { expect, it } from "vitest";
import { isExternalUrl, linkIn, wouldRun } from "./links";

it("only web addresses leave the app", () => {
  for (const url of ["https://example.com/a?b", "http://127.0.0.1:8080"]) expect(isExternalUrl(url)).toBe(true);
  for (const url of ["file:///C:/Windows/System32/calc.exe", "ms-msdt:/id", "javascript:alert(1)", "picky://hub", "C:\\a.exe", "", undefined, { toString: () => "https://x" }]) expect(isExternalUrl(url)).toBe(false);
});

it("a mail link leaves with an address, and never attaches a file", () => {
  for (const url of ["mailto:mina@example.com", "MAILTO:mina@example.com?subject=Hi%20there&body=a%0Ab", "mailto:a@example.com,b@example.com?cc=c@example.com"]) expect(isExternalUrl(url), url).toBe(true);
  for (const url of ["mailto:", "mailto:?subject=x", "mailto:mina", "mailto:mina@example.com?attach=C:\\secret.txt", "mailto:mina@example.com?Attachment=x", "mailto:a@b/../c", "mailto:\"a b\"@example.com", "mailto:mina@example.com#x"]) expect(isExternalUrl(url), url).toBe(false);
});

it("finds the address a second start was given", () => {
  expect(linkIn(["--flag", "picky://hub/vault"])).toBe("picky://hub/vault");
  expect(linkIn(["PICKY://settings/voice"])).toBe("PICKY://settings/voice");
  expect(linkIn(["--allow-file-access-from-files", "C:\\picky://x"])).toBeUndefined();
  expect(linkIn([])).toBeUndefined();
});

it("does not open what Windows would run", () => {
  for (const path of ["C:\\a\\setup.EXE", "C:\\a\\run.cmd", "C:\\a\\doc.pdf.lnk", "C:\\a\\x.ps1", "C:\\a\\x.exe. ", "C:\\a\\x.js::$DATA", "C:\\a\\site.url", "C:/a/x.hta"]) expect(wouldRun(path), path).toBe(true);
  for (const path of ["C:\\a\\report.pdf", "C:\\exe\\notes.md", "C:\\a\\README", "C:\\a\\한글.docx", "C:\\a\\page.html"]) expect(wouldRun(path), path).toBe(false);
  expect(wouldRun("C:\\a\\x.rb", ".COM;.EXE;.RB")).toBe(true);
  expect(wouldRun("C:\\a\\README", ".COM;;.RB")).toBe(false);
});
