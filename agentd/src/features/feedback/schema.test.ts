import { expect, it } from "vitest";
import { feedbackCommandSchemas } from "./schema.js";
import { PROTOCOL_VERSION } from "../../protocol-base.js";

it("takes attachments by their full path, with a drive only on Windows", () => {
  const accepts = (path: string) => feedbackCommandSchemas[0].safeParse({
    id: "c1", protocolVersion: PROTOCOL_VERSION, type: "submitFeedback", category: "bug", message: "m", diagnostics: "off", attachmentPaths: [path],
  }).success;
  expect(accepts("/Users/me/a.png")).toBe(true);
  expect(accepts("a.png")).toBe(false);
  expect(accepts("")).toBe(false);
  expect(accepts("C:\\Users\\me\\a.png")).toBe(process.platform === "win32");
});
