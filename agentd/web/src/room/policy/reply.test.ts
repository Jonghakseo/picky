import { describe, expect, it } from "vitest";

import { replyPreview, replyReference } from "./reply";

describe("replying to a message", () => {
  it("quotes the message's words, trimmed, and nothing for an empty message", () => {
    expect(replyReference("assistant", "  Deploy on Friday.\r\n\n\n\nThen tag it. ")).toEqual({ role: "assistant", excerpt: "Deploy on Friday.\n\nThen tag it." });
    expect(replyReference("user", " \n ")).toBeNull();
  });

  it("cuts a long message to what the gateway accepts", () => {
    const reply = replyReference("assistant", "가".repeat(3_000));
    expect(reply?.excerpt).toHaveLength(2_000);
    expect(reply?.excerpt.endsWith("…")).toBe(true);
  });

  it("shows the excerpt on one line", () => {
    expect(replyPreview("1. Build\n\n2.  Sign")).toBe("1. Build 2. Sign");
  });
});
