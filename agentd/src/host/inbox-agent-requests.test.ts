import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answerAgentInboxRequest } from "./inbox-agent-requests.js";
import { INBOX_LIMITS } from "./inbox-policy.js";
import { InboxService } from "./inbox-service.js";
import { InboxStore } from "./inbox-store.js";
import { PickyDatabase } from "./picky-db.js";

let root: string;
let database: PickyDatabase;
let service: InboxService;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-inbox-agent-"));
  database = new PickyDatabase(path.join(root, "Host", "picky.db"));
  let ids = 0;
  service = new InboxService({ store: new InboxStore(database), attachmentsDir: path.join(root, "Host", "inbox-attachments"), idFactory: () => `item-${(ids += 1)}` });
});
afterEach(async () => {
  service.stop();
  database.close();
  await rm(root, { recursive: true, force: true });
});

describe("a post from a scheduled job's run", () => {
  it("is kept with the job as its source, so the Hub opens the job, apart from the main agent's own posts", async () => {
    const { item } = await answerAgentInboxRequest(service, "picky", { op: "post", title: "메일 특이사항 1건", key: "mail-watch", sessionLabel: "Picky", cronJobId: "mail-watch" });
    expect(item?.source).toEqual({ kind: "cron", cronJobId: "mail-watch", label: "mail-watch" });

    const main = await answerAgentInboxRequest(service, "picky", { op: "post", title: "주간 정리", sessionLabel: "Picky" });
    expect(main.item?.source).toEqual({ kind: "main", sessionId: "picky", label: "Picky" });
  });

  it("counts toward the job's own posting limit, not the main agent's", async () => {
    for (let index = 0; index < INBOX_LIMITS.postsPerSourcePerHour; index += 1) {
      await answerAgentInboxRequest(service, "picky", { op: "post", title: `점검 ${index}`, cronJobId: "mail-watch" });
    }
    await expect(answerAgentInboxRequest(service, "picky", { op: "post", title: "하나 더", cronJobId: "mail-watch" })).rejects.toMatchObject({ code: "inboxRateLimited" });
    await expect(answerAgentInboxRequest(service, "picky", { op: "post", title: "메인의 글" })).resolves.toMatchObject({ item: { source: { kind: "main" } } });
  });
});
