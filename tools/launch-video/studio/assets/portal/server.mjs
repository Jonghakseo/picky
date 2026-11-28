#!/usr/bin/env node
// 하늘상점 그룹웨어 (Haneul Shop Workspace): the fictional company portal that
// feature film A runs on. Everything here is made up for the film: the company,
// the employee, the bank, the account, and its password and OTP key. Nothing
// real is reached and nothing here is a real secret.
//
// No dependencies, Node's own modules only, so the guest runs it with the Node
// inside Picky.app:
//
//   node server.mjs --cert tls/gw.pem --key tls/gw-key.pem [--port 443] [--lang ko|en]
//                   [--data <dir>] [--no-otp] [--chrome <path>|none] [--user <name>]
//                   [--think <ms>]
//   node server.mjs --totp        print the current OTP code and exit
//
// In the guest, start.sh runs it on 127.0.0.1:443, which needs root on macOS:
// it starts under sudo with --user admin and drops to that user once listening.
//
// --think <ms> (default 0) holds the answer to the sign-in, OTP, and issue POSTs
// for that long, so a take keeps the filled-in page on screen before it moves on.
//
// Every request leaves one line in <data>/access.log: time, method, path, status,
// result. Sign-in steps are tagged login-ok, login-fail, otp-ok, otp-fail. The
// PDF is printed by a headless Chrome of its own (separate profile) when a
// certificate is issued. /__reset clears every session and issued certificate.

import { createHmac, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

// --- fictional account (not a real credential) ---------------------------
const ACCOUNT = { username: "doki.kim", password: "haneul-demo-2026" };
const OTP_SECRET = "JBSWY3DPEHPK3PXP";

// --- options -------------------------------------------------------------
function readOptions(argv) {
  const options = {
    port: 443,
    host: "127.0.0.1",
    lang: "ko",
    data: resolve("portal-data"),
    cert: null,
    key: null,
    otp: true,
    chrome: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    totp: false,
    think: 0,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = () => argv[++i];
    if (flag === "--port") options.port = Number(value());
    else if (flag === "--host") options.host = value();
    else if (flag === "--lang") options.lang = value();
    else if (flag === "--data") options.data = resolve(value());
    else if (flag === "--cert") options.cert = resolve(value());
    else if (flag === "--key") options.key = resolve(value());
    else if (flag === "--no-otp") options.otp = false;
    else if (flag === "--chrome") options.chrome = value();
    else if (flag === "--totp") options.totp = true;
    else if (flag === "--user") options.user = value();
    else if (flag === "--think") options.think = Number(value());
    else throw new Error(`unknown option ${flag}`);
  }
  if (!["ko", "en"].includes(options.lang)) throw new Error("--lang is ko or en");
  if (!Number.isFinite(options.think) || options.think < 0) throw new Error("--think is a number of milliseconds");
  return options;
}

// --- TOTP (RFC 6238: SHA-1, 6 digits, 30 s) ------------------------------
function base32(text) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of text.replace(/=+$/, "").toUpperCase()) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error("bad base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function totp(secret, at = Date.now(), offset = 0) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000) + offset));
  const hash = createHmac("sha1", base32(secret)).update(counter).digest();
  const start = hash[hash.length - 1] & 0x0f;
  return String((hash.readUInt32BE(start) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

function otpMatches(code) {
  // One step either side of now.
  return [-1, 0, 1].some((offset) => totp(OTP_SECRET, Date.now(), offset) === code);
}

// --- words ---------------------------------------------------------------
const WORDS = {
  ko: {
    site: "하늘상점 그룹웨어",
    user: "김도키 · 운영팀",
    logout: "로그아웃",
    menu: [
      ["/approvals", "전자결재"],
      ["/attendance", "근태"],
      ["/leave", "휴가"],
      ["/certificates", "증명서 발급"],
      ["/payroll", "급여"],
      ["/board", "게시판"],
    ],
    menuLabel: "주 메뉴",
    loginTitle: "로그인",
    loginLede: "하늘상점 임직원 계정으로 로그인하세요.",
    username: "아이디",
    password: "비밀번호",
    loginButton: "로그인",
    loginFailed: "아이디 또는 비밀번호가 올바르지 않습니다.",
    otpTitle: "2단계 인증",
    otpLede: "인증 앱에 표시된 6자리 코드를 입력하세요.",
    otpLabel: "인증 코드",
    otpButton: "확인",
    otpFailed: "인증 코드가 올바르지 않습니다. 다시 입력해 주세요.",
    otpOther: "다른 계정으로 로그인",
    homeTitle: "안녕하세요, 김도키 님",
    homeLede: (date) => `${date} · 운영팀`,
    stats: [
      ["결재 대기", "2건", "/approvals"],
      ["남은 연차", "6.5일", "/leave"],
      ["이번 달 근무", "128시간", "/attendance"],
      ["읽지 않은 공지", "3건", "/board"],
    ],
    noticesTitle: "공지사항",
    notices: [
      ["인사팀", "연말정산 서류 제출 안내 (12월 19일까지)", "11.24"],
      ["총무팀", "본사 3층 회의실 예약 방법이 바뀝니다", "11.21"],
      ["보안팀", "12월 정보보호 교육 일정", "11.18"],
    ],
    approvalsTitle: "결재할 문서",
    approvals: [
      ["지출결의", "11월 포장재 구매", "이피코"],
      ["업무협조", "12월 프로모션 상세 페이지 촬영", "한루키"],
    ],
    certTitle: "증명서 발급",
    certLede: "필요한 증명서를 골라 신청하세요. 발급된 문서는 PDF로 내려받을 수 있습니다.",
    certs: [
      ["/certificates/employment", "재직증명서", "현재 재직 중임을 증명합니다."],
      ["/certificates/career", "경력증명서", "입사일부터의 경력과 담당 업무를 증명합니다."],
      ["/certificates/payslip", "급여명세서", "월별 급여 지급 내역입니다."],
      ["/certificates/withholding", "원천징수영수증", "연도별 근로소득 원천징수 내역입니다."],
    ],
    certApply: "신청",
    formTitle: "재직증명서 발급 신청",
    formLede: "신청하면 바로 발급됩니다.",
    purpose: "용도",
    purposes: ["금융기관 제출", "관공서 제출", "비자 신청", "기타"],
    purposeChoose: "선택하세요",
    recipient: "제출처",
    recipientHint: "예: ○○은행 ○○지점",
    copies: "발급 부수",
    language: "언어",
    languages: [["ko", "국문"], ["en", "영문"]],
    idNumber: "주민등록번호 표시",
    idNumbers: [["masked", "뒷자리 가림"], ["full", "전체 표시"]],
    submit: "발급 신청",
    cancel: "취소",
    formMissing: "용도와 제출처를 입력해 주세요.",
    issuedTitle: "발급이 완료되었습니다",
    docNumber: "문서번호",
    issuedOn: "발급일",
    download: "PDF 내려받기",
    backToList: "증명서 목록",
    copiesUnit: (n) => `${n}부`,
    otherTitle: {
      "/approvals": "전자결재",
      "/attendance": "근태",
      "/leave": "휴가",
      "/payroll": "급여",
      "/board": "게시판",
      "/certificates/career": "경력증명서",
      "/certificates/payslip": "급여명세서",
      "/certificates/withholding": "원천징수영수증",
    },
    otherEmpty: "새로 들어온 항목이 없습니다.",
    notFound: "페이지를 찾을 수 없습니다.",
    date: (d) => `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`,
    weekday: (d) => ["일", "월", "화", "수", "목", "금", "토"][d.getDay()] + "요일",
  },
  en: {
    site: "Haneul Shop Workspace",
    user: "Doki Kim · Operations",
    logout: "Sign out",
    menu: [
      ["/approvals", "Approvals"],
      ["/attendance", "Attendance"],
      ["/leave", "Time off"],
      ["/certificates", "Certificates"],
      ["/payroll", "Payroll"],
      ["/board", "Notices"],
    ],
    menuLabel: "Main menu",
    loginTitle: "Sign in",
    loginLede: "Sign in with your Haneul Shop account.",
    username: "Username",
    password: "Password",
    loginButton: "Sign in",
    loginFailed: "The username or password is incorrect.",
    otpTitle: "Two-step verification",
    otpLede: "Enter the 6-digit code shown in your authenticator app.",
    otpLabel: "Verification code",
    otpButton: "Verify",
    otpFailed: "That code is incorrect. Please try again.",
    otpOther: "Sign in with another account",
    homeTitle: "Good morning, Doki",
    homeLede: (date) => `${date} · Operations`,
    stats: [
      ["Waiting for approval", "2", "/approvals"],
      ["Leave days left", "6.5", "/leave"],
      ["Hours this month", "128", "/attendance"],
      ["Unread notices", "3", "/board"],
    ],
    noticesTitle: "Notices",
    notices: [
      ["People", "Year-end tax documents are due December 19", "11.24"],
      ["Office", "New way to book the 3rd floor meeting rooms", "11.21"],
      ["Security", "December information security training", "11.18"],
    ],
    approvalsTitle: "Waiting for you",
    approvals: [
      ["Expense", "November packaging order", "Pico Lee"],
      ["Request", "December promotion product photo shoot", "Ruki Han"],
    ],
    certTitle: "Certificates",
    certLede: "Choose a certificate and request it. Issued documents can be downloaded as PDF.",
    certs: [
      ["/certificates/employment", "Certificate of Employment", "Confirms that you currently work here."],
      ["/certificates/career", "Certificate of Career", "Your positions and duties since you joined."],
      ["/certificates/payslip", "Payslip", "Monthly salary statements."],
      ["/certificates/withholding", "Withholding Tax Receipt", "Yearly income tax withheld."],
    ],
    certApply: "Request",
    formTitle: "Request a Certificate of Employment",
    // Tab titles stay at 47 characters or fewer with " · Haneul Shop Workspace":
    // a longer one reaches Picky cut short, and its Chrome border is not drawn.
    formTab: "Employment certificate",
    formLede: "The certificate is issued as soon as you request it.",
    purpose: "Purpose",
    purposes: ["Submission to a bank", "Submission to a government office", "Visa application", "Other"],
    purposeChoose: "Choose one",
    recipient: "Submit to",
    recipientHint: "e.g. bank and branch",
    copies: "Copies",
    language: "Language",
    languages: [["ko", "Korean"], ["en", "English"]],
    idNumber: "Resident registration number",
    idNumbers: [["masked", "Hide the last digits"], ["full", "Show in full"]],
    submit: "Request certificate",
    cancel: "Cancel",
    formMissing: "Choose a purpose and enter where it will be submitted.",
    issuedTitle: "Your certificate is ready",
    issuedTab: "Certificate issued",
    docNumber: "Document number",
    issuedOn: "Issued on",
    download: "Download PDF",
    backToList: "All certificates",
    copiesUnit: (n) => (n === 1 ? "1 copy" : `${n} copies`),
    otherTitle: {
      "/approvals": "Approvals",
      "/attendance": "Attendance",
      "/leave": "Time off",
      "/payroll": "Payroll",
      "/board": "Notices",
      "/certificates/career": "Certificate of Career",
      "/certificates/payslip": "Payslip",
      "/certificates/withholding": "Withholding Tax Receipt",
    },
    otherEmpty: "Nothing new here.",
    notFound: "Page not found.",
    date: (d) => d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }),
    weekday: (d) => d.toLocaleDateString("en-US", { weekday: "long" }),
  },
};

// The employee and the company printed on the certificate (fictional).
const PERSON = {
  ko: {
    name: "김도키",
    birth: "1994년 4월 12일",
    idMasked: "940412-2******",
    idFull: "940412-2153827",
    address: "서울특별시 마포구 월드컵북로 21길 14, 302호",
    team: "운영팀",
    title: "매니저",
    employeeNo: "H2021-0147",
    joined: "2021년 3월 2일",
    company: "주식회사 하늘상점",
    ceo: "대표이사 박모키",
    companyAddress: "서울특별시 성동구 성수일로 77, 5층",
    businessNo: "214-88-03716",
  },
  en: {
    name: "Doki Kim",
    birth: "April 12, 1994",
    idMasked: "940412-2******",
    idFull: "940412-2153827",
    address: "302, 14 World Cup-ro 21-gil, Mapo-gu, Seoul",
    team: "Operations",
    title: "Manager",
    employeeNo: "H2021-0147",
    joined: "March 2, 2021",
    company: "Haneul Shop Inc.",
    ceo: "Moki Park, CEO",
    companyAddress: "5F, 77 Seongsuil-ro, Seongdong-gu, Seoul",
    businessNo: "214-88-03716",
  },
};

const CERT_WORDS = {
  ko: {
    title: "재 직 증 명 서",
    sectionPerson: "인적 사항",
    sectionWork: "재직 사항",
    name: "성명",
    birth: "생년월일",
    id: "주민등록번호",
    address: "주소",
    team: "소속",
    title2: "직위",
    employeeNo: "사번",
    period: "재직 기간",
    periodValue: (joined) => `${joined} ~ 현재`,
    purpose: "용도",
    recipient: "제출처",
    statement: "위 사실을 증명합니다.",
    docNumber: "문서번호",
    businessNo: "사업자등록번호",
    seal: ["하늘상점", "대표이사인"],
    fileName: (p) => `재직증명서_${p.name}.pdf`,
  },
  en: {
    title: "CERTIFICATE OF EMPLOYMENT",
    sectionPerson: "Personal details",
    sectionWork: "Employment",
    name: "Name",
    birth: "Date of birth",
    id: "Resident registration no.",
    address: "Address",
    team: "Department",
    title2: "Position",
    employeeNo: "Employee no.",
    period: "Period of employment",
    periodValue: (joined) => `${joined} to present`,
    purpose: "Purpose",
    recipient: "Submitted to",
    statement: "This is to certify that the above is true and correct.",
    docNumber: "Document no.",
    businessNo: "Business registration no.",
    seal: ["HANEUL SHOP", "CEO"],
    fileName: (p) => `Certificate of Employment - ${p.name}.pdf`,
  },
};

// --- helpers -------------------------------------------------------------
const escape = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function readBody(request) {
  return new Promise((done, fail) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > 64 * 1024) {
        fail(new Error("body too large"));
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on("end", () => done(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))));
    request.on("error", fail);
  });
}

function readCookie(request, name) {
  for (const part of (request.headers.cookie || "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

// --- server --------------------------------------------------------------
export function startPortal(options) {
  const w = WORDS[options.lang];
  const css = readFileSync(join(HERE, "style.css"));
  mkdirSync(options.data, { recursive: true });
  const issuedDir = join(options.data, "issued");
  const logPath = join(options.data, "access.log");
  const cookieName = "hgw_session";
  // session id -> { stage: "password" | "signed-in" }
  const sessions = new Map();
  // certificate id -> record
  const issued = new Map();
  let issueCount = 0;

  function log(method, path, status, result) {
    appendFileSync(logPath, `${new Date().toISOString()} ${method} ${path} ${status} ${result}\n`);
  }

  function page({ title, tab = title, body, signedIn = true, active = null }) {
    const menu = w.menu
      .map(([href, label]) => {
        const current = active && (active === href || active.startsWith(href + "/"));
        return `<li><a href="${href}"${current ? ' aria-current="page"' : ""}>${escape(label)}</a></li>`;
      })
      .join("");
    return `<!doctype html>
<html lang="${options.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(tab)} · ${escape(w.site)}</title>
<link rel="stylesheet" href="/static/style.css">
</head>
<body class="${signedIn ? "app" : "gate"}">
<header class="topbar">
  <a class="brand" href="${signedIn ? "/home" : "/login"}"><span class="mark" aria-hidden="true"></span>${escape(w.site)}</a>
  ${signedIn ? `<div class="who"><span>${escape(w.user)}</span><a href="/logout">${escape(w.logout)}</a></div>` : ""}
</header>
${
  signedIn
    ? `<div class="frame"><nav class="side" aria-label="${escape(w.menuLabel)}"><ul>${menu}</ul></nav><main class="content">${body}</main></div>`
    : `<main class="gate-main">${body}</main>`
}
</body>
</html>`;
  }

  function send(response, status, html, headers = {}) {
    response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers });
    response.end(html);
  }

  function redirect(response, to, headers = {}) {
    response.writeHead(303, { location: to, "cache-control": "no-store", ...headers });
    response.end();
  }

  // --- pages ---
  function loginPage(failed) {
    return page({
      title: w.loginTitle,
      signedIn: false,
      body: `<section class="card gate-card" aria-labelledby="login-title">
  <h1 id="login-title">${escape(w.loginTitle)}</h1>
  <p class="lede">${escape(w.loginLede)}</p>
  ${failed ? `<p class="error" role="alert">${escape(w.loginFailed)}</p>` : ""}
  <form method="post" action="/login" class="stack">
    <div class="field">
      <label for="username">${escape(w.username)}</label>
      <input id="username" name="username" type="text" autocomplete="username" autocapitalize="off" spellcheck="false" required>
    </div>
    <div class="field">
      <label for="password">${escape(w.password)}</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required>
    </div>
    <button type="submit" class="primary wide">${escape(w.loginButton)}</button>
  </form>
</section>`,
    });
  }

  function otpPage(failed) {
    return page({
      title: w.otpTitle,
      signedIn: false,
      body: `<section class="card gate-card" aria-labelledby="otp-title">
  <h1 id="otp-title">${escape(w.otpTitle)}</h1>
  <p class="lede">${escape(w.otpLede)}</p>
  ${failed ? `<p class="error" role="alert">${escape(w.otpFailed)}</p>` : ""}
  <form method="post" action="/otp" class="stack">
    <div class="field">
      <label for="code">${escape(w.otpLabel)}</label>
      <input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" class="code" required>
    </div>
    <button type="submit" class="primary wide">${escape(w.otpButton)}</button>
  </form>
  <p class="aside"><a href="/logout">${escape(w.otpOther)}</a></p>
</section>`,
    });
  }

  function homePage() {
    const now = new Date();
    const stats = w.stats
      .map(([label, value, href]) => `<li><a class="stat" href="${href}"><span class="stat-label">${escape(label)}</span><span class="stat-value">${escape(value)}</span></a></li>`)
      .join("");
    const notices = w.notices
      .map(([team, title, date]) => `<li><span class="tag">${escape(team)}</span><a href="/board">${escape(title)}</a><time>${escape(date)}</time></li>`)
      .join("");
    const approvals = w.approvals
      .map(([kind, title, who]) => `<li><span class="tag">${escape(kind)}</span><a href="/approvals">${escape(title)}</a><span class="muted">${escape(who)}</span></li>`)
      .join("");
    return page({
      title: w.homeTitle,
      body: `<h1>${escape(w.homeTitle)}</h1>
<p class="lede">${escape(w.homeLede(`${w.date(now)} ${w.weekday(now)}`))}</p>
<ul class="stats">${stats}</ul>
<div class="columns">
  <section class="card" aria-labelledby="approvals-title"><h2 id="approvals-title">${escape(w.approvalsTitle)}</h2><ul class="rows">${approvals}</ul></section>
  <section class="card" aria-labelledby="notices-title"><h2 id="notices-title">${escape(w.noticesTitle)}</h2><ul class="rows">${notices}</ul></section>
</div>`,
    });
  }

  function certificatesPage() {
    const rows = w.certs
      .map(
        ([href, name, about]) => `<li class="cert-row">
  <div><h2><a href="${href}">${escape(name)}</a></h2><p class="muted">${escape(about)}</p></div>
  <a class="button" href="${href}" aria-label="${escape(name)} ${escape(w.certApply)}">${escape(w.certApply)}</a>
</li>`,
      )
      .join("");
    return page({
      title: w.certTitle,
      active: "/certificates",
      body: `<h1>${escape(w.certTitle)}</h1>
<p class="lede">${escape(w.certLede)}</p>
<ul class="card list">${rows}</ul>`,
    });
  }

  function formPage(failed, values = {}) {
    const purposes = w.purposes
      .map((label) => `<option${values.purpose === label ? " selected" : ""}>${escape(label)}</option>`)
      .join("");
    const radios = (name, choices, chosen) =>
      choices
        .map(
          ([value, label]) => `<label class="choice"><input type="radio" name="${name}" value="${value}"${chosen === value ? " checked" : ""}> ${escape(label)}</label>`,
        )
        .join("");
    return page({
      title: w.formTitle,
      tab: w.formTab ?? w.formTitle,
      active: "/certificates",
      body: `<p class="crumb"><a href="/certificates">${escape(w.certTitle)}</a></p>
<h1>${escape(w.formTitle)}</h1>
<p class="lede">${escape(w.formLede)}</p>
${failed ? `<p class="error" role="alert">${escape(w.formMissing)}</p>` : ""}
<form method="post" action="/certificates/employment" class="card form">
  <div class="field">
    <label for="purpose">${escape(w.purpose)}</label>
    <select id="purpose" name="purpose" required>
      <option value=""${values.purpose ? "" : " selected"}>${escape(w.purposeChoose)}</option>
      ${purposes}
    </select>
  </div>
  <div class="field">
    <label for="recipient">${escape(w.recipient)}</label>
    <input id="recipient" name="recipient" type="text" placeholder="${escape(w.recipientHint)}" value="${escape(values.recipient || "")}" required>
  </div>
  <div class="field narrow">
    <label for="copies">${escape(w.copies)}</label>
    <input id="copies" name="copies" type="number" min="1" max="5" value="${escape(values.copies || "1")}" required>
  </div>
  <fieldset class="field">
    <legend>${escape(w.language)}</legend>
    <div class="choices">${radios("language", w.languages, values.language || options.lang)}</div>
  </fieldset>
  <fieldset class="field">
    <legend>${escape(w.idNumber)}</legend>
    <div class="choices">${radios("idNumber", w.idNumbers, values.idNumber || "masked")}</div>
  </fieldset>
  <div class="actions">
    <a class="button quiet" href="/certificates">${escape(w.cancel)}</a>
    <button type="submit" class="primary">${escape(w.submit)}</button>
  </div>
</form>`,
    });
  }

  function issuedPage(record) {
    const rows = [
      [w.docNumber, record.docNumber],
      [w.issuedOn, w.date(record.issuedAt)],
      [w.purpose, record.purpose],
      [w.recipient, record.recipient],
      [w.copies, w.copiesUnit(record.copies)],
    ]
      .map(([k, v]) => `<div><dt>${escape(k)}</dt><dd>${escape(v)}</dd></div>`)
      .join("");
    return page({
      title: w.issuedTitle,
      tab: w.issuedTab ?? w.issuedTitle,
      active: "/certificates",
      body: `<p class="crumb"><a href="/certificates">${escape(w.certTitle)}</a></p>
<section class="card done" aria-labelledby="done-title">
  <h1 id="done-title"><span class="check" aria-hidden="true"></span>${escape(w.issuedTitle)}</h1>
  <dl class="facts">${rows}</dl>
  <div class="actions start">
    <a class="button primary" href="/certificates/issued/${record.id}/pdf" download>${escape(w.download)}</a>
    <a class="button quiet" href="/certificates">${escape(w.backToList)}</a>
  </div>
</section>`,
    });
  }

  function otherPage(path) {
    const title = w.otherTitle[path];
    return page({
      title,
      active: path,
      body: `<h1>${escape(title)}</h1><section class="card empty"><p class="muted">${escape(w.otherEmpty)}</p></section>`,
    });
  }

  // --- certificate PDF ---
  function certificateHtml(record) {
    const lang = record.language;
    const p = PERSON[lang];
    const c = CERT_WORDS[lang];
    const date = WORDS[lang].date(record.issuedAt);
    const row = (k, v) => `<tr><th>${escape(k)}</th><td>${escape(v)}</td></tr>`;
    return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><title>${escape(c.fileName(p))}</title>
<style>
@page { size: A4; margin: 0; }
* { box-sizing: border-box; }
body { margin: 0; font-family: "Apple SD Gothic Neo", "AppleMyungjo", system-ui, sans-serif; color: #1E2422; }
.sheet { width: 210mm; height: 297mm; padding: 24mm 24mm 22mm; position: relative; overflow: hidden; }
.no { font-size: 10pt; color: #6B7572; }
h1 { text-align: center; font-size: ${lang === "ko" ? "30pt" : "22pt"}; letter-spacing: ${lang === "ko" ? "0.2em" : "0.08em"}; margin: 12mm 0 10mm; font-weight: 800; }
h2 { font-size: 11pt; margin: 7mm 0 3mm; color: #1E6B52; }
table { width: 100%; border-collapse: collapse; font-size: 11.5pt; }
th, td { border: 0.4mm solid #1E2422; padding: 2.7mm 4mm; text-align: left; }
th { width: 40mm; background: #F0F3F1; font-weight: 600; }
.statement { text-align: center; font-size: 14pt; margin: 14mm 0 6mm; }
.date { text-align: center; font-size: 13pt; margin: 0 0 12mm; }
.issuer { position: relative; text-align: center; font-size: 12pt; line-height: 1.8; }
.issuer strong { font-size: 17pt; letter-spacing: 0.04em; }
.seal { position: absolute; left: 50%; margin-left: 20mm; top: -3mm; width: 30mm; height: 30mm; }
.foot { position: absolute; left: 24mm; right: 24mm; bottom: 18mm; font-size: 9pt; color: #6B7572; display: flex; justify-content: space-between; border-top: 0.3mm solid #DDE1DE; padding-top: 3mm; }
</style></head>
<body><div class="sheet">
<div class="no">${escape(c.docNumber)} ${escape(record.docNumber)}</div>
<h1>${escape(c.title)}</h1>
<h2>${escape(c.sectionPerson)}</h2>
<table>
${row(c.name, p.name)}
${row(c.birth, p.birth)}
${row(c.id, record.idNumber === "full" ? p.idFull : p.idMasked)}
${row(c.address, p.address)}
</table>
<h2>${escape(c.sectionWork)}</h2>
<table>
${row(c.team, p.team)}
${row(c.title2, p.title)}
${row(c.employeeNo, p.employeeNo)}
${row(c.period, c.periodValue(p.joined))}
${row(c.purpose, record.purpose)}
${row(c.recipient, record.recipient)}
</table>
<p class="statement">${escape(c.statement)}</p>
<p class="date">${escape(date)}</p>
<div class="issuer">
  <strong>${escape(p.company)}</strong><br>${escape(p.ceo)}<br>
  <svg class="seal" viewBox="0 0 100 100" aria-hidden="true">
    <circle cx="50" cy="50" r="45" fill="none" stroke="#C8322B" stroke-width="5"/>
    <circle cx="50" cy="50" r="37" fill="none" stroke="#C8322B" stroke-width="1.8"/>
    <text x="50" y="46" text-anchor="middle" font-size="${lang === "ko" ? 16 : 11}" font-weight="800" fill="#C8322B">${escape(c.seal[0])}</text>
    <text x="50" y="68" text-anchor="middle" font-size="${lang === "ko" ? 13.5 : 14}" font-weight="800" fill="#C8322B">${escape(c.seal[1])}</text>
  </svg>
</div>
<div class="foot"><span>${escape(p.companyAddress)}</span><span>${escape(c.businessNo)} ${escape(p.businessNo)}</span></div>
</div></body></html>`;
  }

  function printPdf(record) {
    mkdirSync(issuedDir, { recursive: true });
    const html = join(issuedDir, `${record.id}.html`);
    const pdf = join(issuedDir, `${record.id}.pdf`);
    writeFileSync(html, certificateHtml(record));
    if (options.chrome === "none" || !existsSync(options.chrome)) {
      return Promise.reject(new Error(`no Chrome at ${options.chrome}`));
    }
    const profile = join(tmpdir(), `haneul-portal-print-${process.pid}`);
    return new Promise((done, fail) => {
      const child = spawn(
        options.chrome,
        [
          "--headless",
          "--disable-gpu",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-extensions",
          `--user-data-dir=${profile}`,
          "--no-pdf-header-footer",
          `--print-to-pdf=${pdf}`,
          pathToFileURL(html).href,
        ],
        { stdio: "ignore" },
      );
      const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
      child.on("error", fail);
      child.on("exit", () => {
        clearTimeout(timer);
        existsSync(pdf) ? done(pdf) : fail(new Error("Chrome did not print the PDF"));
      });
    });
  }

  // --- routing ---
  const protectedOther = new Set(Object.keys(w.otherTitle));

  // Filming only: keeps the page the POST came from on screen a little longer.
  const think = () => (options.think > 0 ? new Promise((done) => setTimeout(done, options.think)) : undefined);

  async function handle(request, response) {
    const url = new URL(request.url, "https://gw.haneulshop.example");
    const path = url.pathname;
    const method = request.method;
    const sid = readCookie(request, cookieName);
    const session = sid ? sessions.get(sid) : undefined;
    const signedIn = session?.stage === "signed-in";
    const done = (status, result) => log(method, path, status, result);

    if (path === "/static/style.css") {
      response.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" });
      response.end(css);
      return done(200, "static");
    }
    if (path === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return done(204, "static");
    }
    if (path === "/__reset") {
      sessions.clear();
      issued.clear();
      issueCount = 0;
      rmSync(issuedDir, { recursive: true, force: true });
      response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      response.end("reset\n");
      return done(200, "reset");
    }
    if (path === "/logout") {
      if (sid) sessions.delete(sid);
      redirect(response, "/login", { "set-cookie": `${cookieName}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax` });
      return done(303, "logout");
    }
    if (path === "/login") {
      if (method === "POST") {
        const form = await readBody(request);
        await think();
        if (form.get("username") === ACCOUNT.username && form.get("password") === ACCOUNT.password) {
          if (sid) sessions.delete(sid);
          const next = randomBytes(18).toString("base64url");
          sessions.set(next, { stage: options.otp ? "password" : "signed-in" });
          redirect(response, options.otp ? "/otp" : "/home", {
            "set-cookie": `${cookieName}=${next}; Path=/; Secure; HttpOnly; SameSite=Lax`,
          });
          return done(303, options.otp ? "login-ok" : "login-ok no-otp");
        }
        send(response, 401, loginPage(true));
        return done(401, "login-fail");
      }
      if (signedIn) {
        redirect(response, "/home");
        return done(303, "redirect");
      }
      send(response, 200, loginPage(false));
      return done(200, "page");
    }
    if (path === "/otp") {
      if (!session) {
        redirect(response, "/login");
        return done(303, "redirect-login");
      }
      if (signedIn) {
        redirect(response, "/home");
        return done(303, "redirect");
      }
      if (method === "POST") {
        const form = await readBody(request);
        await think();
        const code = (form.get("code") || "").replace(/\s/g, "");
        if (otpMatches(code)) {
          session.stage = "signed-in";
          redirect(response, "/home");
          return done(303, "otp-ok");
        }
        send(response, 401, otpPage(true));
        return done(401, "otp-fail");
      }
      send(response, 200, otpPage(false));
      return done(200, "page");
    }

    // Everything below needs a signed-in session.
    if (!signedIn) {
      const to = session ? "/otp" : "/login";
      redirect(response, to);
      return done(303, session ? "redirect-otp" : "redirect-login");
    }
    if (path === "/" || path === "/home") {
      if (path === "/") {
        redirect(response, "/home");
        return done(303, "redirect");
      }
      send(response, 200, homePage());
      return done(200, "page");
    }
    if (path === "/certificates") {
      send(response, 200, certificatesPage());
      return done(200, "page");
    }
    if (path === "/certificates/employment") {
      if (method === "POST") {
        const form = await readBody(request);
        await think();
        const values = Object.fromEntries(form);
        const purpose = (values.purpose || "").trim();
        const recipient = (values.recipient || "").trim();
        const copies = Math.min(5, Math.max(1, Number.parseInt(values.copies, 10) || 1));
        if (!w.purposes.includes(purpose) || !recipient) {
          send(response, 422, formPage(true, values));
          return done(422, "issue-incomplete");
        }
        issueCount += 1;
        const issuedAt = new Date();
        const stamp = `${issuedAt.getFullYear()}-${String(issuedAt.getMonth() + 1).padStart(2, "0")}${String(issuedAt.getDate()).padStart(2, "0")}`;
        const record = {
          id: String(issueCount),
          docNumber: `HS-${stamp}-${String(issueCount).padStart(3, "0")}`,
          issuedAt,
          purpose,
          recipient,
          copies,
          language: values.language === "en" ? "en" : "ko",
          idNumber: values.idNumber === "full" ? "full" : "masked",
        };
        record.pdf = printPdf(record);
        record.pdf.catch(() => {});
        issued.set(record.id, record);
        redirect(response, `/certificates/issued/${record.id}`);
        return done(303, `issue-ok id=${record.id} purpose=${JSON.stringify(purpose)} recipient=${JSON.stringify(recipient)} copies=${copies} language=${record.language} idNumber=${record.idNumber}`);
      }
      send(response, 200, formPage(false));
      return done(200, "page");
    }
    const issuedMatch = path.match(/^\/certificates\/issued\/(\d+)(\/pdf)?$/);
    if (issuedMatch) {
      const record = issued.get(issuedMatch[1]);
      if (!record) {
        send(response, 404, page({ title: w.notFound, body: `<h1>${escape(w.notFound)}</h1>` }));
        return done(404, "not-found");
      }
      if (!issuedMatch[2]) {
        send(response, 200, issuedPage(record));
        return done(200, "page");
      }
      try {
        const file = await record.pdf;
        const name = CERT_WORDS[record.language].fileName(PERSON[record.language]);
        const body = readFileSync(file);
        response.writeHead(200, {
          "content-type": "application/pdf",
          "content-length": body.length,
          "content-disposition": `attachment; filename="certificate-of-employment.pdf"; filename*=UTF-8''${encodeURIComponent(name)}`,
          "cache-control": "no-store",
        });
        response.end(body);
        return done(200, `pdf id=${record.id}`);
      } catch (error) {
        send(response, 503, page({ title: w.notFound, body: `<h1>${escape(w.notFound)}</h1>` }));
        return done(503, `pdf-fail ${JSON.stringify(error.message)}`);
      }
    }
    if (protectedOther.has(path)) {
      send(response, 200, otherPage(path));
      return done(200, "page");
    }
    send(response, 404, page({ title: w.notFound, body: `<h1>${escape(w.notFound)}</h1>` }));
    return done(404, "not-found");
  }

  const server = createServer(
    { cert: readFileSync(options.cert), key: readFileSync(options.key) },
    (request, response) => {
      handle(request, response).catch((error) => {
        log(request.method, request.url, 500, `error ${JSON.stringify(error.message)}`);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    },
  );
  server.listen(options.port, options.host, () => {
    // Port 443 on 127.0.0.1 needs root on macOS: started with sudo, drop to the user once listening.
    if (options.user && process.getuid?.() === 0) {
      process.setgid("staff");
      process.setuid(options.user);
    }
    console.log(`haneul portal (${options.lang}${options.otp ? "" : ", no OTP"}) on https://${options.host}:${options.port}, log ${logPath}`);
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = readOptions(process.argv.slice(2));
  if (options.totp) {
    console.log(totp(OTP_SECRET));
  } else {
    if (!options.cert || !options.key) throw new Error("--cert and --key are required");
    startPortal(options);
  }
}
