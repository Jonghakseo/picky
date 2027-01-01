#!/usr/bin/env node
/**
 * Screenshot sweep of the PWA shell in demo mode, iPhone 14 size (390x844, 2x),
 * light and dark. A shot may name another `viewport` (a phone turned sideways,
 * an unfolded foldable, a desktop window).
 *
 *   node web/tools/shoot-app.mjs                 build, serve, shoot everything
 *   node web/tools/shoot-app.mjs room-list pair  only those shots
 *
 * Writes build/render-gallery/remote-pwa-app/<shot>-<theme>.png.
 *
 * Headless Chrome is driven over CDP instead of `--screenshot` because half of
 * these states only exist after a tap (archive section, collapsed group, sheets).
 * Chrome runs with a throwaway profile and is killed by pid, so a browser the
 * user already has open is never touched.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, dirname, join, normalize, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const webDir = dirname(dirname(fileURLToPath(import.meta.url)));
const repoDir = dirname(dirname(webDir));
const outDir = join(repoDir, "build/render-gallery/remote-pwa-app");
const siteDir = join(tmpdir(), "picky-web-shots");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const attachPhoto = (padBytes = 0) => `
  const canvas = new OffscreenCanvas(4000, 3000);
  const context = canvas.getContext("2d");
  for (let i = 0; i < 400; i += 1) { context.fillStyle = "hsl(" + ((i * 47) % 360) + " 70% 50%)"; context.fillRect((i * 97) % 4000, (i * 61) % 3000, 180, 120); }
  const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.95 });
  const input = document.querySelector(".composer input[type=file]:not([capture])");
  const transfer = new DataTransfer();
  transfer.items.add(new File([jpeg, new Uint8Array(${padBytes})], "도면.jpeg", { type: "image/jpeg" }));
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }))`;

/** click/type/wait run in the page between load and capture. */
const SHOTS = [
  { name: "room-list", url: "/?demo=1" },
  { name: "room-list-group-collapsed", url: "/?demo=1", steps: [{ click: ".group-section .group-header" }] },
  { name: "room-list-archive-open", url: "/?demo=1", steps: [{ click: ".archived-row" }] },
  { name: "room-list-empty", url: "/?demo=1&state=empty" },
  { name: "room-list-mac-offline", url: "/?demo=1&state=offline", steps: [{ wait: 1200 }] },
  { name: "room-list-unreachable", url: "/?demo=1&state=unreachable", steps: [{ wait: 1200 }] },
  { name: "connection-details", url: "/?demo=1&state=unreachable", steps: [{ wait: 1200 }, { click: ".connection-chip" }, { wait: 300 }] },
  { name: "room-list-unreachable-safari", url: "/?demo=1&state=unreachableSafari", steps: [{ wait: 1200 }, { click: ".connection-chip" }, { wait: 300 }] },
  // A phone never paired here whose launch got no answer: what to check instead of an empty room list.
  { name: "never-reached", url: "/?demo=1&state=neverReached" },
  { name: "room-list-device-offline", url: "/?demo=1&state=deviceOffline", steps: [{ wait: 1200 }] },
  { name: "new-pickle-sheet", url: "/?demo=1", steps: [{ click: ".app-topbar .list-new" }] },
  // A group chosen for the new Pickle; the folder rows keep their worktree and pin buttons.
  { name: "new-pickle-sheet-group", url: "/?demo=1", steps: [{ click: ".app-topbar .list-new" }, { click: ".group-choice.group-teal" }] },
  { name: "new-pickle-sheet-desktop", url: "/?demo=1", viewport: { width: 1280, height: 720, mobile: false, scale: 1 }, steps: [{ click: ".list-new" }] },
  // Quick capture (screens/InboxAddSheet.tsx): empty, a reminder chosen, a custom time, filled from a share with its files,
  // the line after adding, and the share screen's Inbox row. The tray button in the top bar is in `room-list`.
  { name: "capture-sheet", url: "/?demo=1", steps: [{ click: ".capture-open" }, { wait: 400 }] },
  { name: "capture-sheet-shared", url: "/share?id=demo-share&demo=1&state=share", steps: [{ wait: 500 }, { click: ".share-inbox" }, { wait: 1200 }] },
  {
    name: "capture-sheet-time",
    url: "/?demo=1",
    steps: [{ click: ".capture-open" }, { wait: 400 }, { type: ["#capture-title", "치과 예약 전화하기"] }, { click: ".capture-when .group-choice:nth-child(4)" }],
  },
  {
    name: "capture-sheet-custom",
    url: "/?demo=1",
    steps: [{ click: ".capture-open" }, { wait: 400 }, { type: ["#capture-title", "분기 보고서 초안 보내기"] }, { click: ".capture-when .group-choice:last-child" }],
  },
  // An add whose answer was lost: the Mac may have it, and adding it again unchanged does not add it twice.
  {
    name: "capture-unknown",
    url: "/?demo=1",
    steps: [{ click: ".capture-open" }, { wait: 400 }, { type: ["#capture-title", "치과 예약 전화하기"] }, { eval: `globalThis.__pickyDemo.control.refuseNextInboxAdd("inboxOutcomeUnknown")` }, { click: ".capture-sheet .primary-button" }, { wait: 500 }],
  },
  {
    name: "capture-added",
    url: "/?demo=1",
    steps: [{ click: ".capture-open" }, { wait: 400 }, { type: ["#capture-title", "치과 예약 전화하기"] }, { click: ".capture-when .group-choice:nth-child(4)" }, { click: ".capture-sheet .primary-button" }, { wait: 500 }],
  },
  { name: "capture-share-target", url: "/share?id=demo-share&demo=1&state=share", steps: [{ wait: 500 }] },
  { name: "capture-sheet-desktop", url: "/?demo=1", viewport: { width: 1280, height: 720, mobile: false, scale: 1 }, steps: [{ click: ".capture-open" }, { wait: 400 }, { click: ".capture-when .group-choice:nth-child(2)" }] },
  { name: "install-guide", url: "/?demo=1&state=install" },
  // Launch splash frames: smile drawing, eyes popping, top of the hop, then
  // looking around while the connection is still being checked.
  { name: "splash-draw", url: "/?demo=1&splash=1", steps: [{ seekAnimations: 180 }] },
  { name: "splash-eyes", url: "/?demo=1&splash=1", steps: [{ seekAnimations: 360 }] },
  { name: "splash-hop", url: "/?demo=1&splash=1", steps: [{ seekAnimations: 640 }] },
  { name: "splash-waiting", url: "/?demo=1&splash=1", steps: [{ seekAnimations: 2300 }] },
  { name: "pair", url: "/?demo=1&state=unpaired" },
  {
    name: "pair-error",
    url: "/?demo=1&state=unpaired",
    // The pairing alphabet has no 0/1/I/O; the demo Mac only accepts PCKY-2345.
    steps: [{ type: ["#pair-code", "ABCD-2345"] }, { click: ".primary-button" }, { wait: 400 }, { scrollToBottom: ".app-scroll" }],
  },
  { name: "pair-locked", url: "/?demo=1&state=locked" },
  // A right code waits for Connect on the Mac, and the form that comes back when the Mac declines.
  {
    name: "pair-waiting",
    url: "/?demo=1&state=unpaired",
    steps: [{ type: ["#pair-code", "PCKY-2345"] }, { click: ".primary-button" }, { wait: 400 }],
  },
  {
    name: "pair-declined",
    url: "/?demo=1&state=unpaired",
    steps: [
      { type: ["#pair-code", "PCKY-2345"] }, { click: ".primary-button" }, { wait: 400 },
      { demo: `answerPairing("rejected")` }, { wait: 300 },
    ],
  },
  { name: "settings", url: "/settings?demo=1" },
  // Comfort options (plan decisions 17, 20, 28, 29).
  { name: "settings-push-kinds", url: "/settings?demo=1&state=pushPrompt", steps: [{ eval: "globalThis.__pickyDemo.store.pushSubscribed.value = true" }, { wait: 400 }] },
  // Android only: how to show a notification Chrome hid as possible spam.
  { name: "settings-android-spam", url: "/settings?demo=1&state=android", steps: [{ eval: "globalThis.__pickyDemo.store.pushSubscribed.value = true" }, { wait: 400 }] },
  { name: "share-unverified", url: "/share?id=demo-share&demo=1&state=shareUnverified", steps: [{ wait: 500 }] },
  { name: "share-unverified-long", url: "/share?id=demo-share&demo=1&state=shareUnverifiedLong", steps: [{ wait: 500 }] },
  {
    name: "share-unverified-over-draft",
    url: "/share?id=demo-share&demo=1&state=shareUnverified",
    steps: [{ wait: 500 }, { eval: 'localStorage.setItem("picky.draft.main", "쓰던 글")' }, { click: ".share-continue" }, { wait: 200 }, { click: ".share-room[data-room-id=main]" }],
  },
  { name: "pair-inactive-revoked", url: "/?demo=1&state=inactiveRevoked", steps: [{ wait: 400 }] },
  { name: "composer-original-photo", url: "/room/s-release?demo=1", steps: [{ wait: 400 }, { eval: attachPhoto() }, { wait: 3000 }] },
  {
    name: "composer-original-photo-on",
    url: "/room/s-release?demo=1",
    steps: [{ wait: 400 }, { eval: attachPhoto() }, { wait: 3000 }, { click: ".attachment-original" }, { wait: 800 }],
  },
  {
    name: "composer-original-photo-too-large",
    url: "/room/s-release?demo=1",
    steps: [{ wait: 400 }, { eval: attachPhoto(21 * 1024 * 1024) }, { wait: 3500 }, { click: ".attachment-original" }, { wait: 500 }],
  },
  { name: "settings-push-blocked", url: "/settings?demo=1&state=ios" },
  { name: "settings-app-closed", url: "/settings?demo=1&state=appClosed" },
  { name: "settings-remote-lock", url: "/settings?demo=1", steps: [{ wait: 300 }, { scrollToBottom: ".app-scroll" }] },
  {
    name: "settings-remote-lock-confirm",
    url: "/settings?demo=1",
    steps: [{ wait: 300 }, { click: ".settings-section:nth-last-of-type(2) .settings-row" }, { wait: 300 }],
  },
  { name: "remote-locked", url: "/?demo=1&state=remoteLocked" },
  {
    name: "settings-diagnostics",
    url: "/settings?demo=1",
    steps: [{ wait: 300 }, { click: "[aria-controls=settings-diagnostics]" }, { wait: 400 }, { scrollToBottom: ".app-scroll" }],
  },
  { name: "preview-text", url: "/preview?room=s-webhook&path=/Users/you/Pickles/picky/agentd/src/server.ts&demo=1" },
  { name: "preview-markdown", url: "/preview?room=s-webhook&path=/Users/you/Pickles/picky/docs/report.md&demo=1" },
  { name: "preview-image", url: "/preview?room=s-webhook&path=/Users/you/Pickles/picky/shot.png&demo=1" },
  { name: "preview-unsupported", url: "/preview?room=s-webhook&path=/Users/you/Pickles/picky/build/Picky.zip&demo=1" },
  // Conversation rooms (src/room). The demo fixtures cover one state per room.
  { name: "room-running", url: "/room/s-archive?demo=1", steps: [{ wait: 300 }] },
  // Pi waits to re-send a failed request: counting down to it, and after the request went out (no time left).
  ...[
    ["room-retrying-countdown", { attempt: 2, maxAttempts: 5, errorCode: "429", errorMessage: "Rate limit reached. Try again later.", retryInMs: 12_400 }],
    ["room-retrying-sent", { attempt: 2, maxAttempts: 5, errorCode: "429", errorMessage: "Rate limit reached. Try again later." }],
  ].map(([name, retry]) => ({
    name,
    url: "/room/s-archive?demo=1",
    steps: [{ wait: 300 }, { eval: `globalThis.__pickyDemo.control.showAutoRetry("s-archive", ${JSON.stringify(retry)})` }, { wait: 300 }, { scrollToBottom: ".room-scroll" }, { wait: 200 }],
  })),
  { name: "room-question", url: "/room/s-webhook?demo=1", steps: [{ wait: 300 }] },
  { name: "room-completed", url: "/room/s-release?demo=1", steps: [{ wait: 300 }] },
  { name: "room-failed", url: "/room/s-queue-migration?demo=1", steps: [{ wait: 300 }] },
  { name: "room-queued", url: "/room/s-docs?demo=1", steps: [{ wait: 300 }] },
  { name: "room-tool-image", url: "/room/s-pipeline?demo=1", steps: [{ wait: 300 }] },
  { name: "room-main", url: "/room/main?demo=1", steps: [{ wait: 300 }] },
  // The main agent's activity line (room/MainActivityRow.tsx): an app it operates, a file step, and a query.
  ...[
    ["room-main-activity-chrome", { kind: "tool", toolCallId: "c1", toolName: "bash", status: "running", argsPreview: JSON.stringify({ command: "picky chrome navigate_page 3 https://github.com/login" }) }],
    ["room-main-activity-files", { kind: "tool", toolCallId: "c2", toolName: "read", status: "running", argsPreview: JSON.stringify({ path: "/repo/README.md" }) }],
    ["room-main-activity-search", { kind: "tool", toolCallId: "c3", toolName: "web_search", status: "running", argsPreview: JSON.stringify({ query: "SwiftUI TimelineView 성능" }) }],
  ].map(([name, activity]) => ({
    name,
    url: "/room/main?demo=1",
    steps: [{ wait: 300 }, { eval: `globalThis.__pickyDemo.control.showMainActivity(${JSON.stringify(activity)})` }, { wait: 600 }, { scrollToBottom: ".room-scroll" }, { wait: 200 }],
  })),
  { name: "room-confirm", url: "/room/s-deploy?demo=1", steps: [{ wait: 300 }] },
  // Second step of a three-question form: the answer chip, a checkbox list, and its own-text row.
  {
    name: "room-question-step2",
    url: "/room/s-webhook?demo=1",
    steps: [
      { wait: 300 },
      { click: ".q-opts .q-opt" },
      { click: ".q-btn.is-primary" },
      { wait: 200 },
      { click: ".q-other .q-opt" },
      { type: [".q-other-field", "PagerDuty 당직"] },
      { wait: 200 },
    ],
  },
  // The waiting question scrolled out of view: the bar above the composer points back at it.
  { name: "room-question-pinned", url: "/room/main?demo=1", steps: [{ wait: 400 }, { scrollTop: ".room-scroll" }, { wait: 300 }] },
  // Answer on the pinned bar scrolls to the waiting delegation question in the conversation.
  { name: "room-main-answer", url: "/room/main?demo=1", steps: [{ wait: 400 }, { scrollTop: ".room-scroll" }, { wait: 500 }, { click: ".q-pin .q-btn" }, { wait: 900 }] },
  // Answered form stays on screen locked; a chip shows another question; the header folds it.
  { name: "room-question-answered", url: "/room/s-release?demo=1", steps: [{ wait: 300 }] },
  {
    name: "room-question-answered-chip",
    url: "/room/s-release?demo=1",
    steps: [{ wait: 300 }, { click: ".q-bubble.is-answered .q-chip:nth-child(2)" }, { wait: 200 }],
  },
  {
    name: "room-question-answered-collapsed",
    url: "/room/s-release?demo=1",
    steps: [{ wait: 300 }, { click: ".q-bubble.is-answered .q-collapse" }, { wait: 200 }],
  },
  { name: "room-select-stacked", url: "/room/s-models?demo=1", steps: [{ wait: 300 }] },
  { name: "room-select-inline", url: "/room/s-flags?demo=1", steps: [{ wait: 300 }] },
  { name: "room-input", url: "/room/s-keys?demo=1", steps: [{ wait: 300 }] },
  { name: "room-editor", url: "/room/s-notes?demo=1", steps: [{ wait: 300 }] },
  { name: "room-mac-offline", url: "/room/s-archive?demo=1&state=offline", steps: [{ wait: 1200 }] },
  {
    name: "room-dictation-app-closed",
    url: "/room/s-archive?demo=1&state=appClosed",
    steps: [{ wait: 300 }, { click: ".actions-leading button.toolbar-icon:nth-of-type(2)" }, { wait: 200 }],
  },
  { name: "room-long-markdown", url: "/room/s-release?demo=1", steps: [{ wait: 300 }, { scrollToBottom: ".room-scroll" }] },
  {
    name: "room-work-artifacts",
    url: "/room/s-release?demo=1",
    steps: [{ wait: 300 }, { click: ".hdr-work" }, { wait: 200 }],
  },
  {
    name: "room-work-changes",
    url: "/room/s-release?demo=1",
    steps: [{ wait: 300 }, { click: ".hdr-work" }, { wait: 200 }, { click: ".panel-tabs .panel-tab:nth-child(2)" }, { wait: 300 }],
  },
  // The diff reader (room/DiffFiles.tsx): the whole branch, its file list, a folded lockfile and the files past the line budget.
  {
    name: "room-work-changes-branch",
    url: "/room/s-release?demo=1",
    steps: [{ wait: 300 }, { click: ".hdr-work" }, { wait: 300 }, { click: ".panel-tabs .panel-tab:nth-child(2)" }, { wait: 300 }, { click: ".panel-list > .panel-tabs .panel-tab:nth-child(2)" }, { wait: 400 }],
  },
  {
    name: "room-work-changes-folded",
    url: "/room/s-release?demo=1",
    steps: [{ wait: 300 }, { click: ".hdr-work" }, { wait: 300 }, { click: ".panel-tabs .panel-tab:nth-child(2)" }, { wait: 300 }, { click: ".panel-list > .panel-tabs .panel-tab:nth-child(2)" }, { wait: 400 }, { scrollTo: "#diff-file-6" }],
  },
  // A computer's browser (docs/remote-pwa-plan.md "폰에서 바뀌는 것"): hover, keyboard sheets, a preview beside the room, the drawer's diff.
  { name: "desktop-bubble-hover", url: "/room/s-release?demo=1", viewport: { width: 1280, height: 800, mobile: false, scale: 1 }, steps: [{ wait: 400 }, { hover: ".bubble-unit:has(.bubble--agent)" }, { wait: 200 }] },
  { name: "desktop-bubble-hover-user", url: "/room/s-release?demo=1", viewport: { width: 1440, height: 900, mobile: false, scale: 1 }, steps: [{ wait: 400 }, { hover: ".bubble-unit:has(.bubble--user)" }, { wait: 200 }] },
  {
    name: "desktop-quick-switch",
    url: "/room/s-release?demo=1",
    viewport: { width: 1280, height: 800, mobile: false, scale: 1 },
    steps: [{ wait: 400 }, { key: { key: "k", code: "KeyK", keyCode: 75, meta: true } }, { wait: 500 }],
  },
  {
    name: "desktop-quick-switch-search",
    url: "/room/s-release?demo=1",
    viewport: { width: 1440, height: 900, mobile: false, scale: 1 },
    steps: [{ wait: 400 }, { key: { key: "k", code: "KeyK", keyCode: 75, meta: true } }, { wait: 500 }, { type: [".quick-switch .list-search-input", "배포"] }, { wait: 200 }],
  },
  {
    name: "desktop-shortcut-help",
    url: "/room/s-release?demo=1",
    viewport: { width: 1280, height: 800, mobile: false, scale: 1 },
    steps: [{ wait: 400 }, { key: { key: "?", code: "Slash", keyCode: 191, shift: true, text: "?" } }, { wait: 500 }],
  },
  { name: "desktop-settings-shortcuts", url: "/settings?demo=1", viewport: { width: 1280, height: 800, mobile: false, scale: 1 }, steps: [{ wait: 300 }, { scrollTo: ".settings-section:nth-last-of-type(2)" }, { wait: 200 }] },
  { name: "desktop-preview-beside", url: "/preview?room=s-webhook&path=/Users/you/Pickles/picky/agentd/src/server.ts&demo=1", viewport: { width: 1280, height: 800, mobile: false, scale: 1 }, steps: [{ wait: 500 }] },
  { name: "desktop-preview-beside-wide", url: "/preview?room=s-webhook&path=/Users/you/Pickles/picky/docs/report.md&demo=1", viewport: { width: 1440, height: 900, mobile: false, scale: 1 }, steps: [{ wait: 500 }] },
  {
    name: "desktop-diff",
    url: "/room/s-release?demo=1",
    viewport: { width: 1440, height: 900, mobile: false, scale: 1 },
    steps: [{ wait: 300 }, { click: ".hdr-work" }, { wait: 300 }, { click: ".panel-tabs .panel-tab:nth-child(2)" }, { wait: 300 }, { click: ".panel-list > .panel-tabs .panel-tab:nth-child(2)" }, { wait: 400 }, { click: ".diff-index li:nth-child(2) .diff-index-row" }, { wait: 300 }],
  },
  {
    name: "desktop-diff-wrap",
    url: "/room/s-release?demo=1",
    viewport: { width: 1280, height: 800, mobile: false, scale: 1 },
    steps: [{ wait: 300 }, { click: ".hdr-work" }, { wait: 300 }, { click: ".panel-tabs .panel-tab:nth-child(2)" }, { wait: 300 }, { click: ".panel-list > .panel-tabs .panel-tab:nth-child(2)" }, { wait: 400 }, { clickIfPresent: '.diff-tools .panel-tab[aria-pressed="false"]' }, { click: ".diff-index li:nth-child(2) .diff-index-row" }, { wait: 300 }],
  },
  {
    name: "room-settings-sheet",
    url: "/room/s-archive?demo=1",
    steps: [{ wait: 300 }, { click: ".settings-chip" }, { wait: 300 }],
  },
  {
    name: "room-send-timing",
    url: "/room/s-archive?demo=1",
    steps: [{ wait: 300 }, { type: [".composer-editor", "내일 아침에 보내줘"] }, { click: ".send-chevron" }, { wait: 200 }],
  },
  {
    name: "room-stop-choice",
    url: "/room/s-pipeline?demo=1",
    steps: [{ wait: 300 }, { click: ".toolbar-icon.is-stop" }, { wait: 200 }],
  },
  // The composer at phone width with three lines typed, to see the text size and the growth.
  {
    name: "room-composer-typed",
    url: "/room/s-archive?demo=1",
    steps: [{ wait: 300 }, { type: [".composer-editor", "보관 정책은 그대로 두고\n오래된 항목만 먼저 정리해 줘\n끝나면 요약해 줘"] }, { wait: 200 }],
  },
  { name: "room-code-block", url: "/room/s-archive?demo=1", steps: [{ wait: 300 }, { scrollTo: ".md pre" }] },
  // On a touch screen the code block's bar is the copy button's 44pt target; the code below it is not.
  { name: "room-code-block-touch", url: "/room/s-archive?demo=1", touch: true, steps: [{ wait: 300 }, { scrollTo: ".md pre" }] },
  { name: "room-mermaid-fallback", url: "/room/s-i18n?demo=1", steps: [{ wait: 600 }] },
  // Android: what another app shared, the room picker, an unpaired phone, and the room it lands in (text and chips, unsent).
  { name: "share-screen", url: "/share?id=demo-share&demo=1&state=share", steps: [{ wait: 600 }] },
  { name: "share-unpaired", url: "/share?id=demo-share&demo=1&state=shareUnpaired", steps: [{ wait: 600 }] },
  { name: "share-placed", url: "/share?id=demo-share&demo=1&state=share", steps: [{ wait: 600 }, { click: ".share-room" }, { wait: 900 }] },
  // The paperclip's menu on a touch screen: take a photo, photos, files.
  { name: "room-attach-menu", url: "/room/s-archive?demo=1", touch: true, steps: [{ wait: 300 }, { click: ".toolbar-icon[aria-haspopup]" }, { wait: 400 }] },
  // A reply opened as a report, with Share beside Copy where the browser can share.
  { name: "room-report-sheet", url: "/room/s-archive?demo=1", steps: [{ wait: 300 }, { click: ".open-report" }, { wait: 600 }] },
  { name: "room-agent-actions", url: "/room/s-release?demo=1", steps: [{ wait: 300 }, { click: ".bubble--agent" }, { wait: 300 }] },
  { name: "room-list-push-prompt", url: "/?demo=1&state=pushPrompt" },
  { name: "room-list-install-prompt", url: "/?demo=1&state=ios" },
  // Layout sizes (app/layout.ts): a phone turned sideways keeps one column; an unfolded
  // Galaxy Z Fold and a small laptop window show the list beside the room.
  { name: "layout-phone-landscape", url: "/room/main?demo=1", viewport: { width: 844, height: 390, mobile: true }, steps: [{ wait: 300 }] },
  { name: "layout-fold-open", url: "/room/main?demo=1", viewport: { width: 750, height: 832, mobile: true }, steps: [{ wait: 300 }] },
  { name: "layout-fold-open-landscape", url: "/room/main?demo=1", viewport: { width: 832, height: 750, mobile: true }, steps: [{ wait: 300 }] },
  { name: "layout-desktop", url: "/room/main?demo=1", viewport: { width: 1280, height: 720, mobile: false, scale: 1 }, steps: [{ wait: 300 }] },
  // The room header's menu: this phone's notifications for the room, and the Picky room's new conversation.
  { name: "room-menu", url: "/room/s-archive?demo=1", steps: [{ wait: 300 }, { click: ".hdr-menu" }, { wait: 200 }] },
  { name: "room-main-menu", url: "/room/main?demo=1", steps: [{ wait: 300 }, { click: ".hdr-menu" }, { wait: 200 }] },
  // An alarm ringing on the Mac on top of the list, and a Pickle whose notifications are off on this phone.
  { name: "room-list-alarm", url: "/?demo=1&state=alarm" },
  { name: "room-list-alarm-desktop", url: "/?demo=1&state=alarm", viewport: { width: 1280, height: 720, mobile: false, scale: 1 } },
  // Room navigation (app/room-attention.ts, app/room-filter.ts, room/policy/pending-send.ts): the other rooms' unread count
  // by the back button, the notice when another Pickle starts waiting, search with an archived result, no result, the
  // "needs answer" chip, a send on its way and one the Mac refused, and the wide layout's list column searching.
  { name: "room-back-count", url: "/room/s-archive?demo=1", steps: [{ wait: 300 }] },
  { name: "room-attention-notice", url: "/room/s-archive?demo=1&state=attention", steps: [{ wait: 1300 }] },
  { name: "room-list-search", url: "/?demo=1", steps: [{ type: [".list-search-input", "정리"] }, { wait: 200 }] },
  { name: "room-list-search-empty", url: "/?demo=1", steps: [{ type: [".list-search-input", "없는 피클"] }, { wait: 200 }] },
  { name: "room-list-needs-answer", url: "/?demo=1", steps: [{ click: ".list-chip" }, { wait: 200 }] },
  {
    name: "room-sending",
    url: "/room/s-release?demo=1&state=sending",
    steps: [{ wait: 300 }, { type: [".composer-editor", "체크리스트도 같이 갱신해 줘"] }, { click: ".send-main" }, { wait: 300 }],
  },
  {
    name: "room-send-failed",
    url: "/room/s-release?demo=1&state=sendFailed",
    steps: [{ wait: 300 }, { type: [".composer-editor", "체크리스트도 같이 갱신해 줘"] }, { click: ".send-main" }, { wait: 500 }],
  },
  {
    name: "room-list-search-desktop",
    url: "/room/s-release?demo=1",
    viewport: { width: 1280, height: 720, mobile: false, scale: 1 },
    steps: [{ wait: 300 }, { type: [".list-search-input", "정리"] }, { wait: 200 }],
  },
  // Tool history (room/ToolHistorySheet.tsx): an activity summary's calls, one call whose output holds HTML (shown as
  // text), a long output the phone cut, the running request from the presence row, the wide layout's drawer, and the
  // count grid an older gateway still shows.
  { name: "tool-history-list", url: "/room/s-release?demo=1", steps: [{ wait: 300 }, { click: ".activity-head" }, { wait: 600 }] },
  {
    name: "tool-history-detail",
    url: "/room/s-release?demo=1",
    steps: [{ wait: 300 }, { click: ".activity-head" }, { wait: 600 }, { click: ".tool-row[data-tool-id='rel-4']" }, { wait: 400 }],
  },
  {
    name: "tool-history-detail-cut",
    url: "/room/s-release?demo=1",
    steps: [{ wait: 300 }, { click: ".activity-head" }, { wait: 600 }, { click: ".tool-row[data-tool-id='rel-7']" }, { wait: 400 }, { scrollToBottom: ".tool-body" }],
  },
  { name: "tool-history-running", url: "/room/s-archive?demo=1", steps: [{ wait: 300 }, { click: ".presence--opens" }, { wait: 900 }] },
  {
    name: "tool-history-desktop",
    url: "/room/s-release?demo=1",
    viewport: { width: 1280, height: 720, mobile: false, scale: 1 },
    steps: [{ wait: 300 }, { click: ".activity-head" }, { wait: 600 }, { click: ".tool-row[data-tool-id='rel-6']" }, { wait: 400 }],
  },
  { name: "tool-history-old-gateway", url: "/room/s-release?demo=1&state=oldGateway", steps: [{ wait: 300 }, { click: ".activity-head" }, { wait: 300 }] },
];

const PHONE = { width: 390, height: 844, mobile: true, scale: 2 };

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

async function buildSite() {
  rmSync(siteDir, { recursive: true, force: true });
  await new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(webDir, "build.mjs"), "--demo", "--out", siteDir], { stdio: "inherit" });
    child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`web build failed (${code})`))));
  });
}

/** Static server with the app's history fallback: unknown paths serve index.html. */
function serve() {
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    let file = resolve(siteDir, "." + normalize(path));
    if (!file.startsWith(siteDir) || extname(file) === "") file = join(siteDir, "index.html");
    try {
      const body = readFileSync(file);
      response.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404).end("not found");
    }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ server, port: server.address().port })));
}

function startChrome(profile) {
  const chrome = spawn(CHROME, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--hide-scrollbars",
    "about:blank",
  ]);
  return new Promise((done, fail) => {
    let log = "";
    const timer = setTimeout(() => fail(new Error(`Chrome did not report a DevTools port:\n${log}`)), 20_000);
    chrome.stderr.on("data", (chunk) => {
      log += chunk;
      const match = log.match(/ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (!match) return;
      clearTimeout(timer);
      done({ chrome, port: Number(match[1]) });
    });
  });
}

/** Minimal CDP client: one socket per tab, numbered commands, awaited replies. */
class Tab {
  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.pending = new Map();
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString());
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      message.error ? entry.fail(new Error(message.error.message)) : entry.done(message.result);
    });
  }

  static async open(port) {
    const target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" }).then((r) => r.json());
    const socket = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((done, fail) => socket.once("open", done).once("error", fail));
    const tab = new Tab(socket);
    tab.targetId = target.id;
    return tab;
  }

  send(method, params = {}) {
    const id = this.next++;
    return new Promise((done, fail) => {
      this.pending.set(id, { done, fail });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "page threw");
    return result.result.value;
  }

  close() {
    this.socket.close();
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function stepScript(step) {
  if (step.demo) {
    // The demo Mac's own move (src/demo/demo-transport.ts `DemoControl`).
    return `(() => { globalThis.__pickyDemo.control.${step.demo}; return true; })()`;
  }
  if (step.seekAnimations !== undefined) {
    // Freezes every running animation at one moment after it started, for frames
    // that pass before a timed capture could catch them.
    return `(() => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = ${Number(step.seekAnimations)}; }
      return true; })()`;
  }
  if (step.scrollTo) {
    return `(() => { const el = document.querySelector(${JSON.stringify(step.scrollTo)});
      if (!el) throw new Error("no element for ${step.scrollTo}");
      el.scrollIntoView({ block: "center" }); return true; })()`;
  }
  if (step.scrollTop) {
    return `(() => { const el = document.querySelector(${JSON.stringify(step.scrollTop)});
      if (!el) throw new Error("no element for ${step.scrollTop}");
      el.scrollTop = 0; return true; })()`;
  }
  if (step.scrollToBottom) {
    return `(() => { const el = document.querySelector(${JSON.stringify(step.scrollToBottom)});
      if (!el) throw new Error("no element for ${step.scrollToBottom}");
      el.scrollTop = el.scrollHeight; return true; })()`;
  }
  if (step.eval) {
    // A state only a script reaches in a demo: a file picked into the composer, a push subscription.
    return `(async () => { ${step.eval}; return true; })()`;
  }
  if (step.clickIfPresent) {
    // A toggle this browser profile may already have on from the other theme's shot.
    return `(() => { document.querySelector(${JSON.stringify(step.clickIfPresent)})?.click(); return true; })()`;
  }
  if (step.click) {
    return `(() => { const el = document.querySelector(${JSON.stringify(step.click)});
      if (!el) throw new Error("no element for ${step.click}");
      el.click(); return true; })()`;
  }
  const [selector, text] = step.type;
  // Preact listens for input events, so set the value natively and dispatch one.
  // The composer is a textarea, so the setter comes from the element's own class.
  return `(() => { const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("no element for ${selector}");
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, ${JSON.stringify(text)});
    el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`;
}

/** Moves the real pointer onto the last element matching `selector`, so `:hover` rules apply as they do for a mouse. */
async function hover(tab, selector) {
  const point = await tab.evaluate(`(() => { const all = document.querySelectorAll(${JSON.stringify(selector)});
    const el = all[all.length - 1]; if (!el) throw new Error("no element for ${selector}");
    el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 20) }; })()`);
  await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
}

/** A real key press through the browser's input pipeline: `{ key, code, keyCode, meta, ctrl, shift, text }`. */
async function pressKey(tab, key) {
  const modifiers = (key.alt ? 1 : 0) | (key.ctrl ? 2 : 0) | (key.meta ? 4 : 0) | (key.shift ? 8 : 0);
  const base = { key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, modifiers };
  await tab.send("Input.dispatchKeyEvent", { type: key.text ? "keyDown" : "rawKeyDown", ...base, ...(key.text ? { text: key.text } : {}) });
  await tab.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function main() {
  const wanted = process.argv.slice(2);
  const shots = wanted.length > 0 ? SHOTS.filter((shot) => wanted.includes(shot.name)) : SHOTS;
  if (shots.length === 0) throw new Error(`no such shot: ${wanted.join(", ")}`);

  await buildSite();
  mkdirSync(outDir, { recursive: true });
  const { server, port } = await serve();
  const profile = mkdtempSync(join(tmpdir(), "picky-web-shot."));
  const { chrome, port: debugPort } = await startChrome(profile);
  const tab = await Tab.open(debugPort);
  await tab.send("Page.enable");
  await tab.send("Runtime.enable");
  try {
    for (const shot of shots) {
      // The screen matches the viewport, as on a phone: the layout reads the screen's short side.
      const viewport = { ...PHONE, ...shot.viewport };
      await tab.send("Emulation.setDeviceMetricsOverride", {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: viewport.scale ?? 2,
        mobile: viewport.mobile,
        screenWidth: viewport.width,
        screenHeight: viewport.height,
      });
      // `touch: true` makes the page a touch screen (`pointer: coarse`), for rules that only a finger gets.
      await tab.send("Emulation.setTouchEmulationEnabled", { enabled: shot.touch === true, maxTouchPoints: shot.touch === true ? 5 : 1 });
      for (const theme of ["light", "dark"]) {
        const url = `http://127.0.0.1:${port}${shot.url}${shot.url.includes("?") ? "&" : "?"}theme=${theme}`;
        await tab.send("Page.navigate", { url });
        await sleep(700);
        for (const step of shot.steps ?? []) {
          if (step.wait) await sleep(step.wait);
          else if (step.hover) await hover(tab, step.hover);
          else if (step.key) await pressKey(tab, step.key);
          else await tab.evaluate(stepScript(step));
        }
        if (shot.steps) await sleep(350);
        const file = join(outDir, `${shot.name}-${theme}.png`);
        const image = await tab.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        writeFileSync(file, Buffer.from(image.data, "base64"));
        console.log(file);
      }
    }
  } finally {
    tab.close();
    chrome.kill("SIGTERM");
    server.close();
    await sleep(300);
    rmSync(profile, { recursive: true, force: true });
  }
}

await main();
