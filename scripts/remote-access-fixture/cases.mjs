// The inputs whose answers scripts/remote-access-fixture/run.sh records from Swift. Deterministic: recording twice gives the same file.
import { readFileSync } from "node:fs";

const nonce = "0123456789abcdef0123456789abcdef";
const cross = (...lists) => lists.reduce((rows, list) => rows.flatMap((row) => list.map((item) => [...row, item])), [[]]);

const bodies = [
  "", "<html>Bad gateway</html>", "null", "[]", "3", '"gateway"', "{", `{"picky":"gateway","nonce":"${nonce}"}`, '{"picky":"gateway","nonce":"other"}', '{"picky":"gateway"}', `{"picky":true,"nonce":"${nonce}"}`,
  '{"error":{"code":"notFound","message":"Unknown endpoint."}}', '{"error":{"code":404,"message":"x"}}', '{"error":"notFound"}', '{"error":null}',
];
const policy = "camera=(self), microphone=(self), geolocation=()";
const headers = [
  {}, { server: "nginx" }, { server: "Cloudflare" }, { "cf-ray": "a-ICN" }, { "cf-ray": "a-ICN", server: "cloudflare", "permissions-policy": policy },
  { "permissions-policy": policy }, { "cf-ray": "a-ICN", "permissions-policy": "camera=()" }, { "cf-ray": "a-ICN", "cf-mitigated": "challenge" },
];
const statuses = [200, 204, 299, 301, 302, 400, 401, 403, 404, 407, 429, 451, 500, 502, 503, 504, 511, 520, 530];
// Headers and bodies by index: the same few go with every status.
const reachability = cross(statuses, headers.keys().toArray(), bodies.keys().toArray()).map(([status, header, body]) => ({ status, header, body }));

const status = [
  "", "The Tailscale GUI failed to start", "{}", "[]", "null", '{"BackendState":"Running"}', '{"BackendState":"NeedsLogin","Self":{"DNSName":"mac.tailnet-1234.ts.net."}}', '{"BackendState":"Stopped"}', '{"BackendState":1}',
  '{"BackendState":"Running","Self":{"DNSName":"mac.tailnet-1234.ts.net."}}', '{"BackendState":"Running","Self":{"DNSName":"mac.tailnet-1234.ts.net"}}', '{"BackendState":"Running","Self":{"DNSName":" mac.ts.net... "}}',
  '{"BackendState":"Running","Self":{"DNSName":"."}}', '{"BackendState":"Running","Self":{"DNSName":""}}', '{"BackendState":"Running","Self":{"DNSName":7}}', '{"BackendState":"Running","Self":null}', '{"BackendState":"Running","Self":[]}', '{"Self":{"DNSName":"a.b."}}',
];

const proxies = ["http://127.0.0.1:17640", "http://127.0.0.1:17640/", "https://127.0.0.1:17640", "http://[::1]:17640", "http://localhost:17640", "http://127.0.0.1:17640/custom", "http://127.0.0.1", "http://127.0.0.1:9999", "http://127.0.0.1:0", "http://user@127.0.0.1:17640", "17640", ""];
const root = (proxy, name = "mac.ts.net", path = "/", extra = {}) => ({ TCP: { 443: { HTTPS: true } }, Web: { [`${name}:443`]: { Handlers: { [path]: { Proxy: proxy, ...extra } } } } });
const good = root(proxies[0]);
const serve = [
  ...proxies.map((proxy) => root(proxy)), root(proxies[0], "other.ts.net"), root(proxies[0], "mac.ts.net", "/custom"), root(proxies[0], "mac.ts.net", "/", { Other: true }),
  { ...good, AllowFunnel: { "mac.ts.net:443": true } }, { ...good, TCP: { 443: { HTTPS: false } } }, { ...good, TCP: { 443: { HTTP: true } } }, { ...good, TCP: { 8443: { HTTPS: true } } }, { ...good, TCP: {} }, { Web: good.Web }, { TCP: good.TCP },
  { Web: { "mac.ts.net:443": { Handlers: { "/": { Path: "/srv" } } } } }, { Web: { "mac.ts.net:443": {} } }, { Web: [] }, { Web: null }, {}, null, [], 5,
].flatMap((value) => ["mac.ts.net", null].map((hostname) => ({ text: JSON.stringify(value), hostname }))).concat([{ text: "", hostname: "mac.ts.net" }, { text: "not json", hostname: "mac.ts.net" }]);

const failures = cross(
  ["", "\n \n", "one", "Serve is not enabled on your tailnet.\nTo enable, visit:\n\n\thttps://login.tailscale.com/f/serve?node=abc\n", Array.from({ length: 9 }, (_, index) => `line ${index}`).join("\n") + "\nsee https://tailscale.com/kb/1", "https://a\nhttps://a\nb\nc\nd\ne\nf\ng\nhttps://a"],
  ["", "error: not logged in\n", "  spaced\ttext  \n", "1\n2\n3\n4\n5\n6\n7 https://b\n8"],
).map(([stdout, stderr]) => ({ stdout, stderr }));

const secret = "AAH-example_token_not_real_000000";
const tokens = ["", ":", `123456789:${secret}`, ` 123456789:${secret}`, `12:${secret}`, `123:${secret}`, `${"1".repeat(20)}:${secret}`, `${"1".repeat(21)}:${secret}`, `12a:${secret}`, `١٢٣٤:${secret}`, `1234:${"a".repeat(19)}`, `1234:${"a".repeat(20)}`, `1234:${"a".repeat(100)}`, `1234:${"a".repeat(101)}`, `1234:${secret}:x`, `1234:${secret}.`, `1234:${secret}é`, "not a token", `1234${secret}`, `1234:${secret}\n`];
const codes = [
  "", "  \n", "K7QM-2XRT", " k7qm-2xrt ", "Picky 연결 코드: k7qm-2xrt\n\nMac의 Picky Hub > 원격 접속 > 메신저에서 이 코드를 입력하면 이 계정이 연결돼요.", "k7qm2xrt", "K7QM 2XRT", "xK7QM-2XRT", "K7QM-2XRTx", "K7QM-2XRT-ABCD", "(K7QM-2XRT)", "연결K7QM-2XRT코드",
  "AAAA-BBBB CCCC-DDDD", "a".repeat(40), "a".repeat(41), "가".repeat(40), "가".repeat(41), "😀".repeat(20), "😀".repeat(21), "long text without a code long text without a code", "K7QM\u20112XRT", "\u00a0abcd\u3000", "____-____", "1234-5678",
];
const links = ["https://t.me/my_picky_bot?start=pk_abc", "https://t.me/my-bot?start=a-b_C9", "http://t.me/bot?start=a", "https://evil.example/bot?start=a", "https://t.me.evil.example/bot?start=a", "https://t.me/bot", "https://t.me/bot?start=", "https://t.me/?start=a", "https://t.me/a/b?start=c", "https://t.me/bot?x=1&start=abc", "https://t.me/bot?start=a%20b", "https://t.me/bot?start=a%62", "https://t.me/bot?start=a&start=b", "https://t.me/bot?start=a#start=b", "tg://resolve?domain=bot&start=a", "", "https://t.me/b%6Ft?start=%C3%A9"];

const recorded = readFileSync("contracts/remote/audit/activity.jsonl", "utf8").split("\n").filter((line) => line !== "");
const lines = [
  ...recorded, "", "{", "[]", "null", '{"at":"2026-12-13T05:0', '{"action":"command"}', '{"at":"2026-12-13T05:00:00.000Z"}', '{"at":5,"action":"command"}', '{"at":"2026-12-13T05:00:00.000Z","action":5}', '{"at":"2026-12-13T05:00:00Z","action":"command"}',
  '{"at":"2026-12-13T14:00:00+09:00","action":"command"}', '{"at":"2026-12-13","action":"command"}', '{"at":"2026-12-13 05:00:00","action":"command"}', '{"at":"yesterday","action":"command"}', '{"at":"2026-12-13T05:00:00.120Z","action":"새 기록","deviceName":"갤럭시"}',
];

// Pages: files of many shapes, read with chunks that cut lines at every place.
const line = (index, device = "dev_a") => JSON.stringify({ at: new Date(1_797_000_000_000 + index * 1_000).toISOString(), action: "push.preferences", deviceId: device, note: "가나다".repeat(index % 5) });
const block = (from, count, device) => Array.from({ length: count }, (_, index) => line(from + index, device?.(index) ?? "dev_a")).join("\n");
const mixed = (index) => (index % 2 === 0 ? "dev_a" : "dev_b");
const folders = [
  {}, { "audit.jsonl": "" }, { "audit.jsonl": `${block(0, 12)}\n` }, { "audit.jsonl": block(0, 12) }, { "audit.jsonl": `${line(1)}\n{"at":"2026-12-13T05:0` }, { "audit.jsonl": `\n\n${line(1)}\n\n\n${line(2)}\nrubbish\n` },
  { "audit.jsonl": `${block(20, 10, mixed)}\n`, "audit.jsonl.1": `${block(10, 10, mixed)}\n`, "audit.jsonl.3": `${block(0, 10)}\n` }, { "audit.jsonl.2": `${block(0, 5)}\n` }, { "audit.jsonl": `${block(0, 60, mixed)}\n`, "audit.jsonl.4": `${block(0, 5)}\n` },
];
const pages = cross(folders.keys().toArray(), [64, 300, 65_536], [500, 1_048_576], [1, 7, 40], [null, "dev_b", "dev_nobody"]).map(([folder, chunkBytes, maxScanBytes, limit, deviceId]) => ({ folder, chunkBytes, maxScanBytes, limit, deviceId }));

const addresses = ["", "  ", "picky.example.com", "https://picky.example.com", "https://picky.example.com/", "https://picky.example.com///", " https://picky.example.com ", "http://picky.example.com", "https://", "//", "https://picky.example.com:8443", "picky.example.com:8443/", "https://picky.example.com/app", "https://picky.example.com/app/", "https://picky.example.com/app?x=1#y", "ftp://picky.example.com", "https://user@picky.example.com"];
const log = [
  "2026-12-14T00:00:00Z INF |  https://argued-libraries-affiliate-distance.trycloudflare.com  |", "INF https://A-B.TryCloudflare.com", "INF https://trycloudflare.com", "INF Registered tunnel connection connIndex=0", "2026 ERR failed to request quick Tunnel: x", "2026 ERR Cannot determine default origin certificate path",
  "2026 ERR Configuration file /x/y.yml was empty", '2026 ERR Register tunnel error from server side error="Unauthorized: Tunnel not found"', "INF Tunnel not found", "ERR at the start", "2026 ERR ", "2026 ERR    spaced  ", "",
];

process.stdout.write(JSON.stringify({ nonce, headers, bodies, folders, reachability, status, serve, failures, tokens, codes, links, lines, pages, addresses, log, homes: ["/Users/example"] }));
