/** Which of cloudflared's error lines become the reason the settings page shows for a failed temporary address. */
import { describe, expect, it } from "vitest";
import { tunnelErrorMessage } from "./quick-tunnel-log.js";

describe("tunnelErrorMessage", () => {
  it("drops the lines cloudflared prints on every start", () => {
    expect(tunnelErrorMessage("2026-12-13T11:19:29Z ERR Configuration file /Users/me/Library/Application Support/Picky/Remote/cloudflared-quick-tunnel.yml was empty")).toBeUndefined();
    expect(tunnelErrorMessage("2026-10-05T05:34:07Z ERR Cannot determine default origin certificate path. No file cert.pem in [~/.cloudflared]")).toBeUndefined();
  });

  it("keeps a real error about the configuration file", () => {
    const line = "2026-12-13T11:19:29Z ERR Configuration file /Users/me/.cloudflared/config.yml could not be parsed: yaml: line 3: did not find expected key";
    expect(tunnelErrorMessage(line)).toBe("Configuration file /Users/me/.cloudflared/config.yml could not be parsed: yaml: line 3: did not find expected key");
    expect(tunnelErrorMessage('2026-10-05T05:34:08Z ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: no such host')).toBe(
      'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: no such host',
    );
  });
});
