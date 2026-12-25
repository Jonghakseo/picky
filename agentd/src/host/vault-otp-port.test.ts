/** One-time codes against what the Mac app's Swift code answered (`scripts/host-rules-fixture/run.sh` records the answers), and the pictures they are read from. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readVaultOtpQr } from "./vault-otp-qr.js";
import { vaultOtpHandover } from "./vault-otp-handover.js";
import { parseVaultTotp, vaultTotpCode, vaultTotpLink } from "./vault-totp.js";

interface Read { secret: string; algorithm: string; digits: number; period: number; issuer: string | null; account: string | null; codes: Array<[string, number]>; link: string; isSameAgain: boolean }
type Case =
  | { rule: "totp"; input: { text: string; at: number[] }; answer: { problem: string } | Read }
  | { rule: "handover"; input: { itemName: string; hosts: string[]; language: "en" | "ko" }; answer: string };
const cases = JSON.parse(readFileSync(new URL("../../../contracts/host-rules/vault-otp.json", import.meta.url), "utf8")) as Case[];
const casesOf = <Rule extends Case["rule"]>(rule: Rule): Array<Extract<Case, { rule: Rule }>> => cases.filter((each): each is Extract<Case, { rule: Rule }> => each.rule === rule);

describe("one-time codes, as the Mac app makes them", () => {
  // parity: P24-130, P24-132, P24-133
  it("reads every key the same way, refuses it for the same reason, and makes the same codes", () => {
    expect(casesOf("totp").length).toBeGreaterThan(150);
    for (const { input, answer } of casesOf("totp")) {
      const totp = parseVaultTotp(input.text);
      const read = typeof totp === "string" ? { problem: totp } : {
        secret: /secret=([A-Z2-7]*)/.exec(vaultTotpLink(totp))![1],
        algorithm: totp.algorithm, digits: totp.digits, period: totp.period, issuer: totp.issuer ?? null, account: totp.account ?? null,
        codes: input.at.map((at) => { const { code, secondsLeft } = vaultTotpCode(totp, at); return [code, secondsLeft]; }),
      };
      if ("link" in answer) expect(answer, JSON.stringify(input.text)).toMatchObject(read);
      else expect(read, JSON.stringify(input.text)).toEqual(answer);
    }
  });

  // parity: P24-134
  it("keeps one link for every spelling of a key, which reads as the same key again", () => {
    const linkOf = (text: string): string => { const totp = parseVaultTotp(text); return typeof totp === "string" ? totp : vaultTotpLink(totp); };
    expect(new Set(["JBSWY3DPEHPK3PXP", "jbsw y3dp-ehpk 3pxp", " JBSWY3DPEHPK3PXP== \n"].map(linkOf)).size).toBe(1);
    for (const { input, answer } of casesOf("totp")) {
      const totp = parseVaultTotp(input.text);
      // An issuer without an account comes back as an account, in Swift too; the codes are the same.
      if (typeof totp !== "string" && "isSameAgain" in answer && answer.isSameAgain) expect(parseVaultTotp(vaultTotpLink(totp)), JSON.stringify(input.text)).toEqual(totp);
    }
  });

  it("asks an agent to register one in the Mac's words, but for the computer's name", () => {
    expect(casesOf("handover").length).toBe(6);
    for (const { input, answer } of casesOf("handover")) expect(vaultOtpHandover(input)).toBe(answer.replace("on this Mac.", "on this computer."));
  });
});

describe("the QR code in a picture of a tab", () => {
  const picture = (name: string): Uint8Array => readFileSync(new URL(`./__tests__/otp-qr/${name}`, import.meta.url));

  // parity: P25-047
  it("gives the key, and tells a picture without a code from a code that is no key", async () => {
    expect(await readVaultOtpQr(picture("setup.png"))).toEqual(parseVaultTotp("otpauth://totp/Example%20Site:me@example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Example%20Site"));
    expect(await readVaultOtpQr(picture("web-address.png"))).toBe("notAKey");
    const damaged = Uint8Array.from(picture("setup.png"));
    damaged.fill(0, 60, 400);
    for (const other of [damaged, picture("setup.png").subarray(0, 300), new Uint8Array(), Buffer.from("GIF89a, and so on, for longer than a header")]) expect(await readVaultOtpQr(other)).toBe("noQr");
  });
});
