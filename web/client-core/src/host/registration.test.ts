import { expect, it } from "vitest";
import { mainAgentWords } from "@src/platform/main-agent-words";
import { registrationFor } from "./registration";

it("offers to operate apps exactly when the main agent on Windows is told that it can", () => {
  const { capabilities } = registrationFor({ presenter: true, shell: true, voice: true, vault: true, recorder: true });
  expect(mainAgentWords("win32").operatesApps).toBe(capabilities.includes("deviceControl"));
});
