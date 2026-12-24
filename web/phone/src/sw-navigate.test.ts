/**
 * The service worker's answer to a navigation: the cached shell at once when there is one, so a launch
 * does not wait on a tunnel's fresh connection. A reload into a new build (`FRESH_PARAM`) and a first
 * visit ask the network first: its page when it has one, the cached shell when the network fails,
 * answers with a server error (a tunnel's 502 or 530 page while the Mac is down), or says nothing for a
 * few seconds (a sleeping Mac behind Tailscale), so the app opens and shows what it last received.
 */
import { describe, expect, it, vi } from "vitest";
import { addressWithoutFresh, answerNavigation, freshAddress, isFreshNavigation, NAVIGATION_TIMEOUT_MS } from "./sw-navigate";

const shell = () => new Response("<!doctype html><title>Picky</title>", { status: 200 });
const page = (status: number) => async () => new Response(`page ${status}`, { status });
const unreachable = async (): Promise<Response> => {
  throw new TypeError("Failed to fetch");
};

const fresh = { fresh: true };

describe("a launch", () => {
  it("opens the cached shell without asking the network", async () => {
    const network = vi.fn(page(200));
    const answer = await answerNavigation(network, async () => shell());
    expect(await answer.text()).toContain("<title>Picky</title>");
    expect(network).not.toHaveBeenCalled();
  });

  it("waits for the network's page on a first visit, with nothing cached", async () => {
    const answer = await answerNavigation(page(200), async () => undefined);
    expect(await answer.text()).toBe("page 200");
  });
});

describe("a reload into a new build", () => {
  it("is asked of the network, and the page gets its own address back", () => {
    const address = "https://mac.example/share?id=s1#pair=AB";
    expect(isFreshNavigation(address)).toBe(false);
    expect(isFreshNavigation(freshAddress(address))).toBe(true);
    expect(addressWithoutFresh(freshAddress(address))).toBe(address);
    expect(addressWithoutFresh(address)).toBeUndefined();
  });

  it("serves the network's page when it is there", async () => {
    const answer = await answerNavigation(page(200), async () => shell(), fresh);
    expect(await answer.text()).toBe("page 200");
  });

  it.each([500, 502, 503, 530])("serves the cached shell instead of a %i page", async (status) => {
    const answer = await answerNavigation(page(status), async () => shell(), fresh);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain("<title>Picky</title>");
  });

  it("serves the cached shell when the network fails", async () => {
    const answer = await answerNavigation(unreachable, async () => shell(), fresh);
    expect(await answer.text()).toContain("<title>Picky</title>");
  });

  it("passes a client error through", async () => {
    const answer = await answerNavigation(page(404), async () => shell(), fresh);
    expect(answer.status).toBe(404);
  });

  it("passes the server error through when nothing is cached yet", async () => {
    const answer = await answerNavigation(page(502), async () => undefined, fresh);
    expect(answer.status).toBe(502);
  });
});

/** A request the network never answers until the test says so, and a clock the test moves. */
function stalledNetwork() {
  let answer: (response: Response) => void = () => {};
  const fetchPage = () => new Promise<Response>((resolve) => (answer = resolve));
  let pending: { fire: () => void; at: number } | undefined;
  let now = 0;
  const schedule = (fire: () => void, ms: number) => {
    const entry = { fire, at: now + ms };
    pending = entry;
    return () => {
      if (pending === entry) pending = undefined;
    };
  };
  const advance = async (ms: number) => {
    now += ms;
    if (pending && pending.at <= now) {
      const { fire } = pending;
      pending = undefined;
      fire();
    }
    // Let the answer's awaits run.
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  };
  return { fetchPage, schedule, advance, answer: (response: Response) => answer(response), timerPending: () => pending !== undefined };
}

describe("asking the network, which does not answer", () => {
  it("opens the cached shell once the wait runs out", async () => {
    const network = stalledNetwork();
    let settled: Response | undefined;
    void answerNavigation(network.fetchPage, async () => shell(), { ...fresh, schedule: network.schedule }).then((response) => (settled = response));

    await network.advance(NAVIGATION_TIMEOUT_MS - 1);
    expect(settled).toBeUndefined();
    await network.advance(1);
    expect(await settled?.text()).toContain("<title>Picky</title>");
  });

  it("keeps waiting on a first visit, with no shell cached, and serves the page when it comes", async () => {
    const network = stalledNetwork();
    let settled: Response | undefined;
    void answerNavigation(network.fetchPage, async () => undefined, { schedule: network.schedule }).then((response) => (settled = response));

    await network.advance(NAVIGATION_TIMEOUT_MS * 10);
    expect(settled).toBeUndefined();
    network.answer(new Response("page 200", { status: 200 }));
    await network.advance(0);
    expect(await settled?.text()).toBe("page 200");
  });

  it("serves a page that comes in time, and leaves no timer behind", async () => {
    const network = stalledNetwork();
    let settled: Response | undefined;
    void answerNavigation(network.fetchPage, async () => shell(), { ...fresh, schedule: network.schedule }).then((response) => (settled = response));

    await network.advance(NAVIGATION_TIMEOUT_MS - 1);
    network.answer(new Response("page 200", { status: 200 }));
    await network.advance(0);
    expect(await settled?.text()).toBe("page 200");
    expect(network.timerPending()).toBe(false);
  });

  it("keeps the cached shell when the page comes after the wait ran out", async () => {
    const network = stalledNetwork();
    const answers: Response[] = [];
    void answerNavigation(network.fetchPage, async () => shell(), { ...fresh, schedule: network.schedule }).then((response) => answers.push(response));

    await network.advance(NAVIGATION_TIMEOUT_MS);
    network.answer(new Response("late page", { status: 200 }));
    await network.advance(0);
    expect(answers).toHaveLength(1);
    expect(await answers[0]!.text()).toContain("<title>Picky</title>");
  });
});
