// The questions put to the Swift code: written cases for each rule, and random ones from fixed seeds. Every value is made up.
// usage: inputs.mjs <recorder> <out folder>
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

const [recorder, out] = process.argv.slice(2);

/** mulberry32 */
function random(seed) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const int = (below) => Math.floor(next() * below);
  return { next, int, pick: (list) => list[int(list.length)] };
}
const times = (count, make) => Array.from({ length: count }, (_, index) => make(index));

// MARK: Vault

const BASE_TIME = Date.parse("2026-11-05T03:00:00Z");

const SPACES = [0x09, 0x0b, 0x0c, 0x20, 0x85, 0xa0, 0x1680, 0x180e, 0x2000, 0x2003, 0x200a, 0x200b, 0x200c, 0x200d, 0x2028, 0x2029, 0x202f, 0x205f, 0x2060, 0x3000, 0xfeff].map((code) => String.fromCodePoint(code));
const HEADERS = {
  chrome: "name,url,username,password,note",
  safari: "Title,URL,Username,Password,Notes,OTPAuth",
  onePassword: "Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes",
  firefox: '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"',
  bitwarden: "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp",
  lastPass: "url,username,password,totp,extra,name,grouping,fav",
  dashlane: "username,username2,username3,title,password,note,url,category,otpSecret",
  keePass: '"Group","Title","Username","Password","URL","Notes"',
  protonPass: "type,name,url,email,username,password,note,totp",
};
const base64 = (...bytes) => ({ base64: Buffer.concat(bytes.map((part) => Buffer.from(part))).toString("base64") });
// Foundation's JSON reader drops a byte order mark at the start of a text, so no other input may begin with one.
const text = (value) => (value.startsWith("\ufeff") ? base64(value) : { text: value });
const written = [
  ...Object.values(HEADERS).map((header) => {
    const names = header.replaceAll('"', "").split(",");
    const row = (number) => names.map((name) => `"${name.toLowerCase()} ${number}, ""x"""`).join(",");
    return text(`${header}\r\n${row(1)}\r\n${row(2)}\r\n`);
  }),
  "", "\n", ",", "\ufeff", "url", "url,password", "url,password\n", "password\nx\n", "url\nx\n", '"url","password"\n"a","b"', "url;password\na;b\n", "url\tpassword\na\tb\n",
  "\ufeffurl,password\nhttps://a.example,pw", "\ufeff\ufeffurl,password\na,b", '\ufeff"url","password"\na,b', "url\ufeff,password\na,b", "URL , PASSWORD \n a , b ", "url,password,url,password\na,b,c,d\n",
  "name,title,url,password\nN,T,a,b\n,T,a,b\n", "title,name,url,password\nT,N,a,b\n", "Name,Url,PassWord,UserName\nn,u,p,m", "username ,url,password\nme,a,b", "사이트,url,password\n네이버,https://naver.com,비밀번호\n",
  "\nurl,password\na,b\n", "url,password\r\r\na,b", "url,password\ra,b\rc,d", "url,password\n\n\na,b\n\n,\nc,d\n\n", "url,password\n,\n,,\n \n", "url,password\n,only\nonly,\nonly\n", "url,password\na,b,c,d,e\n",
  'url,password\n"a\nb","c\r\nd"\n', 'url,password\n"a,b","c""d"\n', 'url,password\na"b,c"d"\n', 'url,password\n"a"b,"c"d"e\n', 'url,password\n"a" ,"b"\n "a", "b"\n', 'url,password\na,"never closed\nx,y\n', 'url,password\n"",""\n"",""""\n', 'url,password\na,""', 'url,password\na,', 'url,password\n"a"\r"b"\r\n"c"\n', 'url,password\n"\r\n","\r"\n',
  "url,password\na,b\u2028c,d\u0085e,f", "url,password\na\u0000b,c\u0000d\n", "url,username,password\nhttps://한글.example,김지원,비밀 번호 🥒\n", "url,username,password\na, me , pw \n", "url,password\na,\u0301b\n", "url,password\na,\"\u0301b\"\n", "url,name,password\na,e\u0301,b\nc,\u00e9,d\n",
  ...SPACES.map((space) => `${space}url${space},password\n${space}a${space},${space}b${space}\n`), ...SPACES.map((space) => `url,password,name\na,b,${space}\nc,d,x${space}y${space}\n`),
].map((entry) => (typeof entry === "string" ? text(entry) : entry));
const csv = [
  ...written,
  base64([0xff, 0xfe], Buffer.from("url,password\na,b", "utf16le")), base64("url,password\na,", [0xc3, 0x28]), base64("url,password\n", [0xb3, 0xd7, 0xc0, 0xcc], ",b\n"), base64("url,password\na,", [0xed, 0xa0, 0x80]),
  base64("url,password\na,", [0xc0, 0x80]), base64("url,password\na,", [0xf0, 0x9f, 0xa5]), base64([0xef, 0xbb, 0xbf]), base64("url,password\na,", [0xef, 0xbf, 0xbf]), base64("url,password\na,", [0xef, 0xbb, 0xbf], "b\n"),
  ...times(260, (index) => {
    const { int, pick } = random(1000 + index);
    const pieces = ["a", "비밀", "🥒", '"', '""', ",", "\n", "\r\n", "\r", " ", "\t", "", "https://a.example", "pw", "x y", "e\u0301", "\u00a0"];
    const field = () => {
      const value = times(int(4), () => pick(pieces)).join("");
      return int(3) > 0 ? `"${value.replaceAll('"', '""')}"` : value;
    };
    const header = pick([...Object.values(HEADERS), "password,url", "url,username,password", "Url,Name,Password"]);
    const width = header.split(",").length;
    return text(`${pick(["", "\ufeff"])}${header}${times(int(6), () => pick(["\n", "\r\n", "\r"]) + times(width - (int(5) === 0 ? 1 : 0), field).join(",")).join("")}${pick(["", "\n", "\r\n"])}`);
  }),
];

const label = (length) => "a".repeat(length);
const addresses = [
  "https://github.com/login", "https://Accounts.Example.COM./signin?next=/x#top", "example.com", "EXAMPLE.com/path", "example.com?x", "example.com#x", "example.com.", "example.com..", ".example.com", "", " ", "https://", "https:///x",
  "http://a.example", "HTTPS://a.example", "Https://a.example/", "android://hash@com.example.app/", "ftp://a.example", "://a.example", "x://y://z", "https://a.example/://", "a.example/x://y", " https://a.example ", "https ://a.example", "https:// a.example",
  "https://user@a.example", "https://user:pw@a.example/", "https://a.example:443", "https://a.example:8443/", "https://[::1]/", "https://192.168.0.1/admin", "10.0.0.1", "1.2.3.4.5", "a.1", "a.1b", "https://intranet/", "localhost", "https://a_b.example", "https://-a.example", "https://a-.example", "https://a--b.example", "https://xn--bj0bj06e.example",
  "https://한글.example", "https://a.한국", "https://b\u00fccher.example", "https://\u212a.example", "https://a.example\u0301", "https://a.exam ple", "https://a.example\\x", "https://a%2eexample", "https://*.example.com", "https://a..example", "https://a.example/é", "https://a.example\u200b", "\u200bhttps://a.example\u200b", "x\ufeffhttps://a.example", "https://\ufeffa.example", "https://\u0130.example",
  `https://${label(63)}.example`, `https://${label(64)}.example`, `https://${times(4, () => label(62)).join(".")}.b`, `https://${times(4, () => label(62)).join(".")}.bb`, `https://${times(4, () => label(62)).join(".")}.b.`, "https://a.example/?q=@:[]%", "https://\u0661.\u0662", "https://a.\u0661", "mailto:me@a.example", "https:/a.example", "https:a.example", "//a.example/x", "javascript:alert(1)",
].map((address) => ({ address }));

const item = (id, name, hosts, username) => ({ id, name, hosts, ...(username === undefined ? {} : { username }) });
const plan = (logins, items = [], held = {}) => ({ logins: logins.map(([url, username = "me", password = "pw", name = null, ...rest]) => [url, username, password, name, ...rest]), items, held });
const cucumber = "👩‍👩‍👧";
const plans = [
  plan([]),
  plan([["https://github.com/login", "me", "same"], ["https://gitlab.com/x", "me", "newer"], ["https://new.example/"], ["http://insecure.example/"], ["https://empty.example/", "me", ""]], [item("same", "GitHub", ["github.com"], "me"), item("changed", "GitLab", ["gitlab.com"], "me")], { same: "same", changed: "older" }),
  plan([["https://accounts.google.com/", "Me@Example.com"], ["https://google.com/", "me@example.com"], ["https://google.com/", "Me@Example.com"]], [item("a", "Google", ["google.com"], "Me@Example.com")], { a: "pw" }),
  plan([["https://github.com/"]], [item("t", "API", ["github.com"])]),
  plan([["https://big.example/", "me", "x".repeat(16_385)], ["https://max.example/", "me", "x".repeat(16_384)], ["https://a.example/", "u".repeat(201)], ["https://b.example/", "u".repeat(200)], ["https://c.example/", "bad\u0007name"], ["https://d.example/", "del\u007f"], ["https://e.example/", "next\u0085line"], ["https://f.example/", cucumber.repeat(200)], ["https://g.example/", cucumber.repeat(201)], ["https://h.example/", "a\r\nb"], ["", "me"], ["", "me", ""], ["http://x", "u".repeat(201)]]),
  plan([["https://a.example/1", "me", "one", null, 5], ["https://a.example/2", "me", "two", null, 9], ["https://a.example/3", "me", "three", null, 7], ["https://a.example/4", "me", "four", "Named", 9], ["https://b.example/", "me", "b"]]),
  // Several lines of one kept item, one of them the password it has.
  plan([["https://a.example/", "me", "one"], ["https://b.example/", "me", "two"], ["https://c.example/", "me", "three"]], [item("k", "Kept", ["a.example", "b.example", "c.example"], "me")], { k: "two" }),
  plan([["https://a.example/", "me", "one", null, 3], ["https://b.example/", "me", "two", null, 3], ["https://c.example/", "me", "three", null, 1]], [item("k", "Kept", ["a.example", "b.example", "c.example"], "me")], { k: "old" }),
  plan([["https://a.example/", "me", "one"]], [item("k", "Kept", ["a.example"], "me"), item("l", "Later", ["a.example"], "me")], { l: "one" }),
  plan([["https://a.example/", "me", "one"]], [item("k", "Kept", ["a.example"], "me")]),
  plan([["https://a.example/", "", "one"], ["https://a.example/", "", "two"]], [item("k", "Kept", ["a.example"], "")], { k: "two" }),
  // Text that is the same to a reader and not byte for byte.
  plan([["https://a.example/", "e\u0301", "one"], ["https://a.example/", "\u00e9", "two"]]),
  plan([["https://a.example/", "e\u0301", "p\u00e9"]], [item("k", "Kept", ["a.example"], "\u00e9")], { k: "pe\u0301" }),
  // Names.
  plan([["https://a.example/", "me", "pw", "Work"], ["https://b.example/", "me", "pw", "work"], ["https://c.example/", "", "pw", "WORK"], ["https://d.example/", "", "pw", "Work"], ["https://b.example/", "you", "pw", "Work"]], [item("k", " work ", ["z.example"], "me")]),
  plan([["https://a.example/", "me"], ["https://a.example/", "you"], ["https://a.example/", ""]]),
  plan([["https://a.example/", ""], ["https://b.example/", "me", "pw", "a.example"], ["https://c.example/", "", "pw", "a.example"], ["https://d.example/", "", "pw", "a.example"]], [item("k", "b.example (me)", ["z.example"], "me")]),
  plan([["https://a.example/", "me", "pw", "x".repeat(100)], ["https://b.example/", "", "pw", "x".repeat(90)], ["https://c.example/", "", "pw", "x".repeat(80)], ["https://d.example/", "me", "pw", `${"x".repeat(79)} y`]]),
  plan([["https://a.example/", "", "pw", cucumber.repeat(81)], ["https://b.example/", "", "pw", cucumber.repeat(80)], ["https://c.example/", "u".repeat(120), "pw", cucumber.repeat(80)], ["https://c.example/", `${"u".repeat(120)}2`, "pw", cucumber.repeat(80)]]),
  plan([["https://a.example/", "me", "pw", "ｆｕｌｌ"], ["https://b.example/", "me", "pw", "카페"], ["https://c.example/", "me", "pw", "\u110f\u1161\u1111\u1166"], ["https://d.example/", "me", "pw", " \u200b카페\u3000"], ["https://e.example/", "me", "pw", "\u200b"], ["https://f.example/", "me", "pw", "line\nbreak"]]),
  plan([["https://a.example/", "me", "pw", "\u0130stanbul"], ["https://b.example/", "me", "pw", "i\u0307stanbul"], ["https://c.example/", "me", "pw", "\u03a3\u03a3"], ["https://d.example/", "me", "pw", "\u03c3\u03c3"], ["https://e.example/", "me", "pw", "Stra\u00dfe"], ["https://f.example/", "me", "pw", "STRASSE"]]),
  plan(times(14, (index) => [`https://a.example/${index}`, `user${index}`, "pw", "Same"]).concat(times(4, (index) => [`https://s${index}.example/`, "", "pw", "Same"]))),
  ...times(220, (index) => {
    const { int, pick } = random(5000 + index);
    const hosts = ["a.example", "b.example", "c.example", "login.a.example"];
    const users = ["me", "you", "Me", "", "지원"];
    const names = ["Work", "work", "a.example", "b.example (me)", "회사", null, null, "", "Work 2", "x".repeat(85)];
    const passwords = ["one", "two", "", "pé", "pe\u0301", "비밀"];
    const items = times(int(5), (number) => item(`i${number}`, `${pick(names) || "Kept"}${pick(["", ` ${number}`])}`, times(1 + int(2), () => pick(hosts)), int(5) === 0 ? undefined : pick(users)));
    return plan(
      times(int(14), () => [`${pick(["https://", "https://", "https://", "", "http://"])}${pick(hosts)}${pick(["", "/", "/x?y", ":1"])}`, pick(users), pick(passwords), pick(names), int(6)]),
      items, Object.fromEntries(items.filter(() => int(4) > 0).map(({ id }) => [id, pick(passwords)])),
    );
  }),
];

// The keys are made up, or the RFC's own test keys.
const RFC = { SHA1: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", SHA256: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA", SHA512: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA" };
const RFC_TIMES = [59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000].map((seconds) => seconds * 1000);
const KEY = "JBSWY3DPEHPK3PXP";
const keyTexts = [
  KEY, KEY.toLowerCase(), "jbsw y3dp-ehpk 3pxp", " JBSWY3DPEHPK3PXP==== \n", "JBSW\nY3DP\u00a0EHPK", "", "   ", "=", "-", "A", "AB", "0189", "JBSWY3DP!", "J\u0301BSWY", "\u00df\u00df", "https://example.com", "한글",
  ...SPACES.map((space) => `${space}JBSW${space}Y3DP${space}`),
  "otpauth://", "otpauth://totp", "otpauth://totp/", "otpauth://totp/x", "otpauth://totp?secret=JBSWY3DP", "otpauth-migration://offline?data=CjEKCkhlbGxv", "OTPAUTH-MIGRATION://x", "otpauth://hotp/a?secret=JBSWY3DP&counter=1", "otpauth://HOTP/a", "otpauth://steam/a?secret=JBSWY3DP",
  ...[
    "secret=JBSWY3DP", "SECRET=jbswy3dp", "secret=", "secret", "secret=JBSW%20Y3DP", "secret=JBSW+Y3DP", "secret=1", "secret=JBSWY3DP&secret=GEZDGNBV", "secret&secret=JBSWY3DP", "secret=JBSWY3DP&issuer=Other&issuer=Third", "secret=JBSWY3DP&issuer=", "secret=JBSWY3DP&issuer=%20", "secret=JBSWY3DP&issuer=A%26B%3DC",
    ...["sha1", "SHA256", "Sha512", "MD5", ""].map((name) => `secret=JBSWY3DP&algorithm=${name}`), ...["6", "7", "8", "5", "9", "+6", "06", " 6", "6.0", "x", ""].map((digits) => `secret=JBSWY3DP&digits=${digits}`),
    ...["1", "30", "60", "300", "301", "0", "-30", "x"].map((period) => `secret=JBSWY3DP&period=${period}`), "secret=JBSWY3DP&image=https://a.example/x.png#top", "&&secret=JBSWY3DP&=x",
  ].map((query) => `otpauth://totp/GitHub:me@example.com?${query}`),
  ...["GitHub", "GitHub:", ":me", "GitHub:me", "GitHub%3Ame", "GitHub%3A%20me%20", "A:b:c", "A%253Ab", "/x", "a/b", "%ED%95%9C%EA%B8%80:%F0%9F%A5%92", "한글:me", "a b", "a+b", "%20", "A%20B:c%3Fd%23e", "a;b,c$d'e(f)*g!~"].map((label) => `otpauth://totp/${label}?secret=JBSWY3DP`),
  "OTPAuth://TOTP/GitHub:me?secret=JBSWY3DP", " otpauth://totp/a?secret=JBSWY3DP\n", "otpauth:/totp/a?secret=JBSWY3DP", "otpauth://totp/a?secret=JBSWY3DP&issuer=B%20C",
];
const totps = [
  ...Object.entries(RFC).flatMap(([algorithm, secret]) => [6, 7, 8].map((digits) => ({ text: `otpauth://totp/a?secret=${secret}&algorithm=${algorithm}&digits=${digits}`, at: RFC_TIMES }))),
  ...keyTexts.map((value) => ({ text: value, at: [BASE_TIME, BASE_TIME + 29_500] })),
  ...times(60, (index) => {
    const { int, pick } = random(7000 + index);
    const secret = times(1 + int(60), () => pick([..."ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"])).join("");
    return { text: `otpauth://totp/a?secret=${secret}&algorithm=${pick(["SHA1", "SHA256", "SHA512"])}&digits=${6 + int(3)}&period=${1 + int(300)}`, at: times(3, () => int(4_000_000_000) * 1000 + int(1000)) };
  }),
];
const handovers = ["en", "ko"].flatMap((language) => [["GitHub", ["github.com"]], ['회사 "메일"', ["a.example", "b.example"]], ["No site", []]].map(([itemName, hosts]) => ({ itemName, hosts, language })));

// MARK: Statistics

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ZONES = ["Asia/Seoul", "America/New_York", "Europe/London", "UTC", "America/Sao_Paulo", "Pacific/Auckland"];
const BASE = Date.parse("2026-11-05T03:00:00Z");
const KINDS = ["mainMessage", "voiceRequest", "quickInput", "screenGuide", "spokenReply", "taskCompleted", "alarmRang", "reviewComment", "remoteRequest", "screenContextRequest"];

const ledgers = [
  { timeZone: "Asia/Seoul", steps: [] },
  { timeZone: "Asia/Seoul", steps: [{ do: "record", kind: "mainMessage", count: 0 }, { do: "record", kind: "mainMessage", count: -2 }, { do: "record", kind: "spokenReply", count: 0, id: "a" }, { do: "record", kind: "spokenReply", id: "a" }].map((step) => ({ now: BASE, ...step })) },
  // The oldest id is forgotten first, and then counts again.
  { timeZone: "UTC", steps: [...times(501, (index) => ({ do: "record", kind: "spokenReply", id: `r${index}`, now: BASE })), { do: "record", kind: "spokenReply", id: "r1", now: BASE }, { do: "record", kind: "spokenReply", id: "r0", now: BASE }, { do: "record", kind: "alarmRang", id: "r1", now: BASE }] },
  { timeZone: "Asia/Seoul", steps: ["2026-11-04T14:59:59.999Z", "2026-11-04T15:00:00Z", "2026-12-31T15:00:00Z"].map((at) => ({ do: "record", kind: "mainMessage", now: Date.parse(at) })) },
  ...times(80, (index) => {
    const { int, pick } = random(9000 + index);
    const id = () => `id-${int(6)}`;
    return {
      timeZone: pick(ZONES),
      steps: times(5 + int(30), (step) => {
        const now = BASE + step * int(9) * HOUR;
        const source = pick(["voice", "voice-follow-up", "text", "text-follow-up", "Voice", "invoice", ""]);
        const maybe = (key, value) => (int(3) === 0 ? {} : { [key]: value });
        switch (int(6)) {
          case 0: return { do: "record", now, kind: pick(KINDS), ...maybe("count", int(5)), ...maybe("id", id()), ...maybe("at", now - int(4) * DAY) };
          case 1: return { do: "main", now, source, screenshots: int(3), ...(int(4) === 0 ? { display: pick(["Done", ""]) } : {}) };
          case 2: return { do: "followUp", now, ...maybe("source", source) };
          case 3: return { do: "steer", now, ...maybe("source", source) };
          case 4: return { do: "pointer", now, id: id(), ...maybe("contextId", id()) };
          default: return { do: "annotation", now, id: id(), ...maybe("contextId", id()), mode: pick(["replace", "append", "clear"]), marks: int(3) };
        }
      }),
    };
  }),
];

const TRACKS = ["hello", "voice", "dailyPicky", "pickleJar", "streak", "tokens", "team", "weekend"];
const LOCALES = ["ko_KR", "en_US", "ar_EG", "fa_IR"];
const dayOf = (at) => new Date(at).toISOString().slice(0, 10);
function medalCase(seed, { days, records, gap = () => 1 }) {
  const { int, pick } = random(seed);
  const now = BASE + int(400) * DAY + int(24) * HOUR;
  const busy = pick([1, 5, 40]);
  return {
    timeZone: pick(ZONES), locale: pick(LOCALES), now,
    records: times(records, () => {
      const createdAt = now - int(days * 24 * 60) * 60_000 + (int(40) === 0 ? 2 * DAY : 0);
      return {
        project: pick(["picky", "Picky", "카페", "카페".normalize("NFD"), ...times(int(60), (index) => `p${index}`)]), createdAt, lastActivityAt: createdAt + int(3 * 24 * 60) * 60_000,
        ...(int(3) === 0 ? {} : { status: pick(["completed", "completed", "failed", "running"]) }),
        followUpCount: int(12 * busy) * int(2), delegationCount: int(3), changedFileCount: int(12 * busy), artifactCount: int(3), toolCallCount: int(12 * busy), subagentCount: int(4 * busy),
      };
    }),
    usage: times(int(40), () => [dayOf(now - (int(40) - 2) * DAY), int(400_000 * busy), int(90_000), int(3_000_000)]),
    activity: Object.fromEntries(KINDS.filter(() => int(4) > 0).map((kind) => {
      let at = now + DAY;
      return [kind, Object.fromEntries(times(int(45), () => [dayOf((at -= gap(int) * DAY)), int(busy * 3)]))];
    })),
    recorded: Object.fromEntries(times(int(4), () => [`${pick(TRACKS)}.${1 + int(3)}`, now - int(900) * DAY])),
  };
}
const medals = [
  { timeZone: "Asia/Seoul", now: BASE, records: [], usage: [], activity: {}, recorded: {} },
  { timeZone: "Asia/Seoul", now: BASE, records: [], usage: [], activity: {}, recorded: { "streak.2": BASE - DAY, "hello.3": BASE, "hello.1": BASE - 5 * DAY } },
  // A day that is no day of the calendar counts toward a total and dates nothing.
  { timeZone: "Asia/Seoul", now: BASE, records: [], usage: [], activity: { mainMessage: { "2026-02-30": 10, "2026-03-01": 90 }, voiceRequest: { "2026-13-01": 4, "2026-01-05": 6 } }, recorded: {} },
  // Two starts across the days the clocks change, a day apart for a reader and not in hours.
  ...["America/New_York", "America/Sao_Paulo", "Europe/London"].flatMap((timeZone) => ["2026-03-02", "2026-10-27", "2018-10-30"].map((first) => ({
    timeZone, now: Date.parse(`${first}T12:00:00Z`) + 20 * DAY, recorded: {}, usage: [],
    records: times(15, (index) => ({ project: "p", createdAt: Date.parse(`${first}T17:00:00Z`) + index * DAY, lastActivityAt: Date.parse(`${first}T18:00:00Z`) + index * DAY })),
    activity: { mainMessage: Object.fromEntries(times(15, (index) => [dayOf(Date.parse(`${first}T12:00:00Z`) + index * DAY), 1])) },
  }))),
  ...times(40, (index) => medalCase(20_000 + index, { days: 60, records: 40 })),
  ...times(10, (index) => medalCase(21_000 + index, { days: 30, records: 140, gap: (int) => 1 + (int(6) === 0 ? 1 : 0) })),
  ...times(2, (index) => medalCase(22_000 + index, { days: 500, records: 600 })),
];

// MARK: Answers

/** One case a line, so that a change shows as the cases it changes. */
function record(file, rules) {
  const questions = Object.entries(rules).flatMap(([rule, inputs]) => inputs.map((input) => ({ rule, input })));
  // Escaped, so that no editor or diff changes an invisible character.
  const ascii = (line) => line.replace(/[\u007f-\uffff]/gu, (character) => [...Array(character.length).keys()].map((at) => `\\u${character.charCodeAt(at).toString(16).padStart(4, "0")}`).join(""));
  const run = spawnSync(recorder, { input: questions.map((question) => `${ascii(JSON.stringify(question))}\n`).join(""), encoding: "utf8", maxBuffer: 1 << 28 });
  if (run.status !== 0) throw new Error(`the recorder failed: ${run.stderr}`);
  const answers = run.stdout.trimEnd().split("\n");
  if (answers.length !== questions.length) throw new Error(`${questions.length} questions, ${answers.length} answers`);
  const lines = questions.map(({ rule, input }, index) => ascii(`{"rule":"${rule}","input":${JSON.stringify(input)},"answer":${answers[index]}}`));
  writeFileSync(path.join(out, file), `[\n${lines.join(",\n")}\n]\n`);
  console.log(`${file}: ${Object.entries(rules).map(([rule, inputs]) => `${rule} ${inputs.length}`).join(", ")}`);
}
record("vault-import.json", { csv, host: addresses, plan: plans });
record("vault-otp.json", { totp: totps, handover: handovers });
record("activity-ledger.json", { ledger: ledgers, medals });
