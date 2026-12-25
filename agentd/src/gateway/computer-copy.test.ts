/** What the gateway says itself: to the letter what it was on a Mac, and never a Mac on a PC. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pcWords } from "../remote/computer-words.js";
import { forComputer } from "./computer-copy.js";
import { everySentence } from "./messenger/__tests__/every-sentence.js";
import { CONFIRMATION_COPY } from "./messenger/confirmation-copy.js";
import { MESSENGER_COPY, messengerCopy } from "./messenger/copy.js";
import { buildPushPayload } from "./push/push-copy.js";

const every = (computer: "Mac" | "PC") => Object.fromEntries((["ko", "en"] as const).map((language) => [language, {
  messenger: everySentence(forComputer(MESSENGER_COPY[language], computer)), confirmation: everySentence(forComputer(CONFIRMATION_COPY[language], computer)),
  locked: buildPushPayload({ kind: "remoteLocked", badge: 1 }, language, computer),
}]));

describe("the messenger, its confirmations and the lock's push", () => {
  it("say on a Mac what they said before a PC had words of its own", () => {
    expect(every("Mac")).toEqual(JSON.parse(readFileSync(new URL("./messenger/__tests__/mac-sentences.json", import.meta.url), "utf8")));
  });

  // parity: P24-045
  it("name no Mac and no Keychain on a PC, with the particle that fits", () => {
    const lines = (computer: "Mac" | "PC"): string[] => Object.values(every(computer))
      .flatMap(({ messenger, confirmation, locked }) => [Object.values(messenger), Object.values(confirmation), locked.body].flat(2)).map((line) => line.replaceAll(/<Mac\d>/g, ""));
    const said = lines("PC");
    expect(said.length).toBeGreaterThan(200);
    expect(said.filter((line) => /\bmac|\ub9e5|keychain|\ud0a4\uccb4\uc778|PC[\uc774\uc744\uc740\uacfc](?![\uac00-\ud7a3])|PC\uc774\ub098/i.test(line))).toEqual([]);
    // Nothing changed but the words for the computer.
    expect(said).toEqual(lines("Mac").map(pcWords));
  });

  it("leave what the user or an agent wrote as it is", () => {
    const pc = forComputer(MESSENGER_COPY.en, "PC");
    expect([pc.notifyQuestion("Fix the Mac build"), pc.help("Mac"), forComputer(CONFIRMATION_COPY.en, "PC").enrollMain("mac.example/Mac")]).toEqual([
      "\u2753 Pickle is waiting for your answer: Fix the Mac build\nAnswer it on the PC or the web.", expect.stringMatching(/^Messages you send here go to Mac on your PC,/),
      "The main agent wants to read the QR code on the page at mac.example/Mac and register an OTP. Picky keeps the setup key on this PC.",
    ]);
  });

  it("are the ones of the computer the gateway runs on", () => {
    expect(messengerCopy("en").stoppedOnMac).toBe(`This request was stopped on the ${process.platform === "darwin" ? "Mac" : "PC"}.`);
  });
});
