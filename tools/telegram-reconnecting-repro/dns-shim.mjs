// Preload (`--import`) that makes dns.lookup answer api.telegram.org the way getaddrinfo does on a Mac
// that has some non-link-local IPv6 address (for example Tailscale's fd7a:115c:a1e0::/48 on a utun)
// but no global IPv6 route: A first, then AAAA. TG_SECOND overrides the second address (an IPv4 blackhole
// such as 10.255.255.1 stands in for an IPv6 path that drops packets).
import dns from "node:dns";
const original = dns.lookup;
const mode = process.env.TG_DNS ?? "v4first";
dns.lookup = function (host, options, callback) {
  if (typeof options === "function") { callback = options; options = {}; }
  if (host !== "api.telegram.org" || mode === "off") return original.call(this, host, options, callback);
  const v4 = { address: "149.154.166.110", family: 4 };
  const second = process.env.TG_SECOND ? { address: process.env.TG_SECOND, family: process.env.TG_SECOND.includes(":") ? 6 : 4 } : { address: "2001:67c:4e8:f004::9", family: 6 };
  const list = mode === "v6first" ? [second, v4] : [v4, second];
  if (options && options.all) return process.nextTick(callback, null, list);
  return process.nextTick(callback, null, list[0].address, list[0].family);
};
