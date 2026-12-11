/**
 * Runs the production TelegramAdapter against the real api.telegram.org with a made-up token, and prints every
 * connection state it reports with a timestamp. A working network ends in `failed unauthorized` (the token is fake);
 * the bug shows as `reconnecting network` forever.
 *
 *   cd agentd && node --import ../tools/telegram-reconnecting-repro/dns-shim.mjs --import tsx \
 *     ../tools/telegram-reconnecting-repro/live-adapter.ts
 * Env: TG_DNS=off|v4first|v6first, TG_SECOND=<address>, RUN_SECONDS (default 150), WRAP_FETCH=1 logs each fetch's cause,
 * GATEWAY_DEFAULTS=1 applies the gateway's network defaults first (the fix).
 */
import { applyGatewayNetworkDefaults } from "../../agentd/src/gateway/network-defaults.js";
import { TelegramAdapter } from "../../agentd/src/gateway/messenger/telegram/adapter.js";
import type { TelegramFetch } from "../../agentd/src/gateway/messenger/telegram/bot-api.js";

if (process.env.GATEWAY_DEFAULTS === "1") console.log("gateway network defaults", applyGatewayNetworkDefaults());
const started = Date.now();
const at = () => `${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s`;
const wrapped: TelegramFetch | undefined = process.env.WRAP_FETCH === "1"
  ? async (url, init) => {
    const t = Date.now();
    const method = url.split("/").pop();
    try {
      const response = await fetch(url, init);
      console.log(`${at()}   fetch ${method} -> HTTP ${response.status} (${Date.now() - t} ms)`);
      return response;
    } catch (error) {
      const cause = (error as { cause?: { code?: string; name?: string } }).cause;
      console.log(`${at()}   fetch ${method} threw ${(error as Error).name} cause=${cause?.name}/${cause?.code} (${Date.now() - t} ms)`);
      throw error;
    }
  }
  : undefined;

const adapter = new TelegramAdapter({ token: "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", ...(wrapped ? { fetch: wrapped } : {}) });
adapter.start({
  account: async (account) => console.log(`${at()} account ${account.name}`),
  connection: (connection) => {
    const retry = "retryAt" in connection && connection.retryAt ? ` retry in ${((Date.parse(connection.retryAt) - Date.now()) / 1000).toFixed(1)}s` : "";
    console.log(`${at()} ${connection.state}${"reason" in connection && connection.reason ? ` ${connection.reason}` : ""}${retry}`);
  },
  readCursor: () => undefined,
  writeCursor: async () => {},
  receive: async () => {},
  commandMenu: () => [],
});
setTimeout(() => void adapter.stop().then(() => { console.log(`${at()} stopped`); process.exit(0); }), Number(process.env.RUN_SECONDS ?? 150) * 1000);
