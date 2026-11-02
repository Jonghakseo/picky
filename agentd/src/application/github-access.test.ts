import { describe, expect, it } from "vitest";
import { DaemonGithubAccess, GithubRequestError, GithubRequestHolder, GITHUB_UNAVAILABLE } from "./github-access.js";
import type { GithubAgentOperation } from "../domain/github-follow.js";

type Socket = { name: string };

function holder(socket: Socket | undefined) {
  const sent: Array<{ socket: Socket; requestId: string; sessionId: string; operation: GithubAgentOperation }> = [];
  const requests = new GithubRequestHolder<Socket>(() => socket, (to, event) => void sent.push({ socket: to, requestId: event.requestId, sessionId: event.sessionId, operation: event.operation }));
  return { requests, sent };
}

describe("a Pickle's follow request on the Host's link", () => {
  it("is sent to the holder with the session it names, and settles with the holder's result", async () => {
    const host: Socket = { name: "host" };
    const { requests, sent } = holder(host);
    const access = new DaemonGithubAccess((sessionId, operation) => requests.request(sessionId, operation));
    const pending = access.follow("s1", { repo: "o/r", number: 7, move: true });
    await Promise.resolve();
    expect(sent).toMatchObject([{ socket: host, sessionId: "s1", operation: { op: "follow", repo: "o/r", number: 7, move: true } }]);
    requests.complete(host, { requestId: sent[0]!.requestId, result: { repo: "o/r", number: 7, alreadyFollowing: false } });
    await expect(pending).resolves.toEqual({ repo: "o/r", number: 7, alreadyFollowing: false });
  });

  it("rejects with the Host's code and message, so the tool can say why", async () => {
    const host: Socket = { name: "host" };
    const { requests, sent } = holder(host);
    const pending = requests.request("s1", { op: "unfollow", number: 7 });
    await Promise.resolve();
    requests.complete(host, { requestId: sent[0]!.requestId, errorCode: "githubNotFound", errorMessage: "This Pickle does not follow it." });
    await expect(pending).rejects.toMatchObject({ code: "githubNotFound", message: "This Pickle does not follow it." });
    await expect(pending).rejects.toBeInstanceOf(GithubRequestError);
  });

  it("fails when the holder's link drops with the request in flight, and is not sent again", async () => {
    const host: Socket = { name: "host" };
    const { requests, sent } = holder(host);
    const pending = requests.request("s1", { op: "follow", number: 1 });
    await Promise.resolve();
    requests.holderLeft(host);
    await expect(pending).rejects.toThrow(GITHUB_UNAVAILABLE);
    expect(sent).toHaveLength(1);
  });

  it("waits for a holder, up to the bound", async () => {
    const { requests } = holder(undefined);
    await expect(requests.request("s1", { op: "follow", number: 1 }, 20)).rejects.toThrow(GITHUB_UNAVAILABLE);
  });
});
