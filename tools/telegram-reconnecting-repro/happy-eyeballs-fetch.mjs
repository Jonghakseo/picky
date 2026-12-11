// Simulates a Mac whose getaddrinfo returns both A and AAAA (any non-link-local IPv6 address configured,
// e.g. Tailscale's fd7a:115c:a1e0::/48 on utun), with no global IPv6 route.
import dns from "node:dns";
const order = process.env.ORDER ?? "v4first";
const orig = dns.lookup;
dns.lookup = function (host, opts, cb) {
  if (typeof opts === "function") { cb = opts; opts = {}; }
  if (host !== "api.telegram.org") return orig.call(this, host, opts, cb);
  const v4 = { address: "149.154.166.110", family: 4 }, v6 = { address: "2001:67c:4e8:f004::9", family: 6 };
  const list = order === "v6first" ? [v6, v4] : [v4, v6];
  if (opts && opts.all) return process.nextTick(cb, null, list);
  return process.nextTick(cb, null, list[0].address, list[0].family);
};
for (let i = 0; i < Number(process.env.N ?? 5); i++) {
  const t = Date.now();
  try {
    const r = await fetch("https://api.telegram.org/bot123:abc/getMe", { method: "POST", signal: AbortSignal.timeout(30000) });
    console.log(i, "status", r.status, Date.now() - t, "ms");
  } catch (e) {
    const c = e.cause;
    console.log(i, "ERR", e.name, e.message, "| cause:", c?.name, c?.code, c?.message, c?.errors?.map((x) => `${x.code} ${x.address}`).join(", "), Date.now() - t, "ms");
  }
}
