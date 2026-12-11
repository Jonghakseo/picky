# Telegram "reconnecting (network)" reproduction

Feedback: Picky 0.23.18 (build 3762), macOS 26.7.2, Korea (GMT+9), 2026-12-11. Telegram stays on
`reconnecting (network)`; `picky telegram-status` never shows a `Bot:` line, so `getMe` never succeeded.
curl to api.telegram.org works, the Telegram app works, no exit node, Tailscale Serve was just set up on a new Mac.

## Most likely cause

Node's happy eyeballs (`autoSelectFamily`, on by default since Node 20; the bundled Node 24.22.x still uses a
250 ms per-address attempt timeout) cancels the IPv4 connection to api.telegram.org (149.154.166.110, Amsterdam;
RTT from Korea about 270-350 ms) after 250 ms, then tries the IPv6 address, which has no route, and fails with
`AggregateError ETIMEDOUT [ETIMEDOUT 149.154.166.110, EHOSTUNREACH 2001:67c:4e8:f004::9]`.

That only happens when `getaddrinfo` returns both an A and an AAAA record with the A first, which macOS does once
the Mac has some non-link-local IPv6 address but no global IPv6 route. Tailscale puts `fd7a:115c:a1e0::/48` on its
utun, so turning Tailscale on is enough (same report: nodejs/undici#4184, macOS + Tailscale, curl fine). curl keeps
the IPv4 attempt running (RFC 8305), so it connects. A Mac without IPv6 gets only the A record and Node makes a
single connection with no 250 ms limit, which is why this does not show on most machines.

## Fix

`agentd/src/gateway/network-defaults.ts` raises the gateway's per-address attempt timeout to 2.5 s, and a failed
Telegram call now keeps its error codes and the addresses tried (`TelegramApiError.detail`), which the gateway logs
as `telegram call failed` and the diagnostics bundle carries in `gateway.messenger-events.txt`.
`GATEWAY_DEFAULTS=1` runs `live-adapter.ts` with the fix applied.

## Files

- `happy-eyeballs-fetch.mjs`: plain `fetch` to api.telegram.org with `dns.lookup` answering like such a Mac
  (`ORDER=v4first|v6first`, `N` attempts).
- `dns-shim.mjs`: the same answer as an `--import` preload (`TG_DNS`, `TG_SECOND`).
- `live-adapter.ts`: the production `TelegramAdapter` against the real Bot API with a made-up token, printing each
  state with timestamps (a working network ends in `failed unauthorized`).
- `setter-check.mjs`: the fix direction, `net.setDefaultAutoSelectFamilyAttemptTimeout(2000)`.
- `connect-proxy.py`: logging CONNECT proxy for the HTTPS_PROXY experiment.
- `agentd/src/gateway/messenger/telegram/bot-api-failures.test.ts`: what each fetch failure keeps as detail, and the
  retry schedule.

```bash
N=/Applications/Picky.app/Contents/Resources/agentd-runtime/bin/node
ORDER=v4first N=30 $N tools/telegram-reconnecting-repro/happy-eyeballs-fetch.mjs
cd agentd && TG_DNS=v4first WRAP_FETCH=1 $N --import ../tools/telegram-reconnecting-repro/dns-shim.mjs --import tsx ../tools/telegram-reconnecting-repro/live-adapter.ts
```

## Results (2026-12-11, this Mac in Korea, bundled Node 24.22.2, ping RTT 267/300/354 ms)

| Case | Result | Failure cause (lost in Picky) | Cycle in steady state |
|---|---|---|---|
| baseline (A only) | 401 in 0.8-1.2 s | - | - |
| A then unroutable AAAA (Tailscale-like) | 22/30 failed (73%), each in about 250 ms | `AggregateError ETIMEDOUT` | 30 s backoff + 0.25 s |
| AAAA first | 3/3 ok | - | - |
| A then AAAA, attempt timeout 2000 ms | flag 3/3 ok, `net.setDefaultAutoSelectFamilyAttemptTimeout` 10/10 ok | - | - |
| A then AAAA, `--no-network-family-autoselection` | 3/3 ok | - | - |
| curl with the same two addresses | 3/3 ok via IPv4 | - | - |
| A then a blackholed address | always fails at 10.5 s | `UND_ERR_CONNECT_TIMEOUT` | 30 s + 10.5 s = about 40 s |
| call that hangs (TLS/HTTP stall) | cut at 30 s (getMe) | TimeoutError | 30 s + 30 s = about 60 s |
| HTTPS_PROXY set | curl uses it, Node fetch ignores it (uses it only with `NODE_USE_ENV_PROXY=1`) | whatever the direct path gives | - |
| TLS interception (self-signed) | fails in about 50 ms | `DEPTH_ZERO_SELF_SIGNED_CERT` / `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` | 30 s |

Before the fix, all of them showed the same `reconnecting (network)` and nothing in `gateway.*.log`.

## What to ask the user

```bash
N=/Applications/Picky.app/Contents/Resources/agentd-runtime/bin/node
$N -e 'require("dns").lookup("api.telegram.org",{all:true},(e,a)=>console.log("lookup",e?.code??"",JSON.stringify(a)));fetch("https://api.telegram.org/").then(r=>console.log("fetch",r.status)).catch(e=>console.log("fetch ERR",e.cause?.code,e.cause?.message,(e.cause?.errors||[]).map(x=>x.code+" "+x.address).join(", ")))'
$N --network-family-autoselection-attempt-timeout=3000 -e 'fetch("https://api.telegram.org/").then(r=>console.log("fetch",r.status)).catch(e=>console.log("fetch ERR",e.cause?.code))'
ifconfig | grep inet6 | grep -v fe80
ping -c 5 149.154.166.110
curl -sv -o /dev/null https://api.telegram.org 2>&1 | grep -E "IPv6|IPv4|Trying|Connected|Immediate"
env | grep -i proxy; scutil --proxy
tail -50 ~/Library/Application\ Support/Picky/Logs/gateway.stderr.log ~/Library/Application\ Support/Picky/Logs/gateway.stdout.log
```

Expected for the happy-eyeballs cause: lookup lists `149.154.166.110` before `2001:67c:4e8:f004::9`, the first fetch
prints `ETIMEDOUT ... ETIMEDOUT 149.154.166.110, EHOSTUNREACH 2001:67c:...`, the second prints `fetch 302`.
A workaround to try until a fix ships: quit Tailscale (or turn its IPv6 off) and toggle Telegram.
