/**
 * The service worker's answer to a navigation: the network's page when it has one, the cached shell
 * when the network fails or answers with a server error (a tunnel's 502 or 530 page while the Mac is
 * down), so the app opens and shows what it last received.
 */
import { describe, expect, it } from "vitest";
import { answerNavigation } from "./sw-navigate";

const shell = () => new Response("<!doctype html><title>Picky</title>", { status: 200 });
const page = (status: number) => async () => new Response(`page ${status}`, { status });
const unreachable = async (): Promise<Response> => {
  throw new TypeError("Failed to fetch");
};

describe("answering a navigation", () => {
  it("serves the network's page when it is there", async () => {
    const answer = await answerNavigation(page(200), async () => shell());
    expect(await answer.text()).toBe("page 200");
  });

  it.each([500, 502, 503, 530])("serves the cached shell instead of a %i page", async (status) => {
    const answer = await answerNavigation(page(status), async () => shell());
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain("<title>Picky</title>");
  });

  it("serves the cached shell when the network fails", async () => {
    const answer = await answerNavigation(unreachable, async () => shell());
    expect(await answer.text()).toContain("<title>Picky</title>");
  });

  it("passes a client error through", async () => {
    const answer = await answerNavigation(page(404), async () => shell());
    expect(answer.status).toBe(404);
  });

  it("passes the server error through when nothing is cached yet", async () => {
    const answer = await answerNavigation(page(502), async () => undefined);
    expect(answer.status).toBe(502);
  });
});
