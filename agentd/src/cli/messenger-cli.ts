import type { Command } from "commander";
import type { EventEnvelope } from "../protocol.js";
import { formatAlarmTime } from "./alarm-time.js";
import { printResult, type CliDeps } from "./cli-deps.js";
import { refuseRemoteCaller } from "./mac-origin.js";

/**
 * `picky telegram-status | telegram-connect | telegram-link | telegram-off`: set up the Telegram channel of remote access by asking
 * Picky (docs/remote-messenger-plan.md decision 14). The app does the work: it keeps the bot token in the Keychain, asks the user on
 * the Mac before turning the channel on or changing its bot token, and runs the gateway. A request that began on the phone or in
 * Telegram changes nothing. The owner link never reaches this output: the Hub shows it as a QR code, and `--open-here` has the app
 * open it in Telegram on this Mac, so a model that runs these commands cannot read it or pass it on.
 */

type MessengerSnapshot = NonNullable<Extract<EventEnvelope, { type: "appControlResult" }>["messenger"]>;
type MessengerAction = "messengerStatus" | "messengerConnect" | "messengerOwnerLink" | "messengerOff";

/** Longer than the daemon's own waits (6 minutes to connect, 30 seconds otherwise), so the daemon's answer arrives first. */
const CONNECT_TIMEOUT_MS = 6.5 * 60_000;
const ACTION_TIMEOUT_MS = 45_000;
const WAIT_OWNER_POLL_MS = 2_000;
const WAIT_OWNER_MAX_SECONDS = 3_600;

const OPENED_ON_MAC = "It was also opened in Telegram on this Mac.";
const CONFIRM_NOTE = "Turning Telegram on or changing its bot token waits for the user to confirm in Picky's Hub on this Mac.";

const STATE_WORDS: Record<MessengerSnapshot["state"], string> = {
  off: "off",
  tokenRequired: "needs a bot token",
  connecting: "connecting",
  awaitingOwner: "waiting for the owner to connect",
  connected: "connected",
  reconnecting: "reconnecting",
  failed: "stopped by an error",
};

const FAILURE_WORDS: Record<string, string> = {
  unauthorized: "Telegram did not accept the bot token. Copy the token from @BotFather again and run picky telegram-connect.",
  invalidCredential: "Telegram did not accept the bot token. Copy the token from @BotFather again and run picky telegram-connect.",
  conflict: "Another program is reading this bot's messages. Stop it (or the other Picky), then turn Telegram on again.",
  rateLimited: "Telegram asked Picky to wait. Picky tries again by itself.",
  network: "Picky could not reach Telegram. Picky tries again by itself.",
};

function matchResult(event: EventEnvelope, commandId: string): Extract<EventEnvelope, { type: "appControlResult" }> | null {
  return event.type === "appControlResult" && event.commandId === commandId ? event : null;
}

type MessengerRequestOptions = { token?: string; tokenFromClipboard?: true; openLinkOnMac?: true };

async function runMessengerAction(deps: CliDeps, action: MessengerAction, options: MessengerRequestOptions = {}): Promise<MessengerSnapshot> {
  const result = await deps.send(
    { type: "runAppControl", action, messenger: { channel: "telegram", ...options } },
    matchResult,
    { timeoutMs: action === "messengerConnect" ? CONNECT_TIMEOUT_MS : ACTION_TIMEOUT_MS },
  );
  if (!result.messenger) deps.fail("Picky did not say what state Telegram is in", 1);
  return result.messenger;
}

function person(value: { name: string; username?: string }): string {
  return value.username ? `${value.name} (@${value.username})` : value.name;
}

/** One line per fact, then where the owner link is and what to do with it. The link itself is never printed. */
export function messengerLines(snapshot: MessengerSnapshot, now: Date): string[] {
  const lines = [`Telegram: ${STATE_WORDS[snapshot.state]}`];
  if (snapshot.account) lines.push(`Bot: ${snapshot.account.username ? `@${snapshot.account.username}` : snapshot.account.name}`);
  if (snapshot.owner) lines.push(`Owner: ${person(snapshot.owner)}, since ${formatAlarmTime(snapshot.owner.approvedAt, now)}`);
  else if (snapshot.state === "awaitingOwner") lines.push("Owner: none yet");
  lines.push(`Bot token: ${snapshot.tokenSaved ? "saved on this Mac" : "not saved"}`);
  if (snapshot.failure) {
    const words = FAILURE_WORDS[snapshot.failure.code] ?? "Telegram stopped working.";
    const retry = snapshot.failure.retryAt ? ` Next try at ${formatAlarmTime(snapshot.failure.retryAt, now)}.` : "";
    lines.push(`Problem: ${words}${retry} (${snapshot.failure.code})`);
  }
  if (snapshot.ownerLink) {
    lines.push(`Picky's Hub shows the owner link as a QR code until ${formatAlarmTime(snapshot.ownerLink.expiresAt, now)}. Scan it with the phone's camera, open it in Telegram, and press Start.`);
    if (snapshot.ownerLink.openedOnMac) lines.push(OPENED_ON_MAC);
  }
  return lines;
}

/** Why `telegram-link` made no link, from the state the app reported. */
function noLinkReason(snapshot: MessengerSnapshot): string {
  if (snapshot.owner || snapshot.state === "connected") return "No link was made: Telegram already has an owner. To connect a different account, remove the owner in Picky's Hub > Remote access first.";
  if (snapshot.state === "off" || snapshot.state === "tokenRequired") return "No link was made: Telegram is not on. Run picky telegram-connect first.";
  return "No link was made: Telegram is not connected yet. Try again in a moment.";
}

export function parseWaitOwnerSeconds(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim())) return Number.NaN;
  const value = Number(raw.trim());
  return value >= 1 && value <= WAIT_OWNER_MAX_SECONDS ? value : Number.NaN;
}

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

export function registerMessengerCommands(program: Command, deps: CliDeps): void {
  program
    .command("telegram-status")
    .description("Show whether Picky's Telegram channel is on, which bot it uses, and who its owner is.")
    .option("--wait-owner <seconds>", "Wait until an owner has connected, checking every 2 seconds (at most 3600)")
    .option("--json", "Emit { schemaVersion: 1, messenger } to stdout")
    .addHelpText("after", `
Picky.app must be running. With --wait-owner the command exits 1 when no owner connected in time.
The Picky main agent cannot use --wait-owner.

Examples:
  $ picky telegram-status
  $ picky telegram-status --wait-owner 300
`)
    .action(async (options: { waitOwner?: string; json?: boolean }) => {
      await deps.run(async () => {
        const waitSeconds = parseWaitOwnerSeconds(options.waitOwner);
        if (waitSeconds !== undefined && Number.isNaN(waitSeconds)) deps.fail(`--wait-owner must be a whole number of seconds from 1 to ${WAIT_OWNER_MAX_SECONDS}`, 64);
        // The main agent's turn would block while it waits (picky-runtime-contract: no --wait option from the main agent).
        if (waitSeconds !== undefined && deps.isMainAgent()) {
          deps.fail("telegram-status --wait-owner cannot be called from the Picky main agent; after the user says they pressed Start, run picky telegram-status once", 64);
        }
        let snapshot = await runMessengerAction(deps, "messengerStatus");
        if (waitSeconds !== undefined) {
          const deadline = deps.now().getTime() + waitSeconds * 1_000;
          while (!snapshot.owner && deps.now().getTime() < deadline) {
            await sleep(Math.min(WAIT_OWNER_POLL_MS, Math.max(0, deadline - deps.now().getTime())));
            snapshot = await runMessengerAction(deps, "messengerStatus");
          }
          if (!snapshot.owner) {
            printResult(deps, options.json, { messenger: snapshot, timedOut: true }, messengerLines(snapshot, deps.now()));
            deps.fail(`No owner connected within ${waitSeconds} seconds`, 1);
          }
        }
        printResult(deps, options.json, { messenger: snapshot }, messengerLines(snapshot, deps.now()));
      });
    });

  program
    .command("telegram-connect")
    .description("Save a Telegram bot token and turn on Picky's Telegram channel. Turning it on or changing the token waits for the user to confirm in Picky's Hub on this Mac.")
    .option("--from-clipboard", "Read the bot token from the Mac's clipboard (copy it from @BotFather first)")
    .option("--token-stdin", "Read the bot token from standard input")
    .option("--open-here", "Also open the owner link in Telegram on this Mac")
    .option("--json", "Emit { schemaVersion: 1, messenger } to stdout")
    .addHelpText("after", `
Without a token option, the token Picky already saved is used.
Turning Telegram on, or giving a different token while it is on, waits for a click in Picky's Hub on this Mac;
until then nothing is saved. The Telegram account that connects as the owner can use Picky the way the person
at this Mac can. When Picky waits for the owner, the Hub shows a one-time owner link as a QR code; the link is
never printed. A request that began on the phone or in Telegram changes nothing.

Examples:
  $ picky telegram-connect --from-clipboard
  $ picky telegram-connect --from-clipboard --open-here
  $ pbpaste | picky telegram-connect --token-stdin
`)
    .action(async (options: { fromClipboard?: boolean; tokenStdin?: boolean; openHere?: boolean; json?: boolean }) => {
      await deps.run(async () => {
        if (options.fromClipboard && options.tokenStdin) deps.fail("Use --from-clipboard or --token-stdin, not both", 64);
        let token: MessengerRequestOptions = {};
        if (options.tokenStdin) {
          const value = (await deps.readStdin()).trim();
          if (!value) deps.fail("No bot token on standard input. Pipe it in, such as pbpaste | picky telegram-connect --token-stdin", 64);
          if (value.length > 512 || /\s/.test(value)) deps.fail("That is not a Telegram bot token", 64);
          token = { token: value };
        } else if (options.fromClipboard) {
          token = { tokenFromClipboard: true };
        }
        await refuseRemoteCaller(deps, "nothing was changed");
        if (!options.json) deps.note(CONFIRM_NOTE);
        const snapshot = await runMessengerAction(deps, "messengerConnect", { ...token, ...(options.openHere ? { openLinkOnMac: true as const } : {}) });
        printResult(deps, options.json, { messenger: snapshot }, messengerLines(snapshot, deps.now()));
      });
    });

  program
    .command("telegram-link")
    .description("Make a new one-time owner link for Picky's Telegram channel and show it as a QR code in Picky's Hub. Whoever opens it and presses Start becomes the owner.")
    .option("--open-here", "Also open the owner link in Telegram on this Mac")
    .option("--json", "Emit { schemaVersion: 1, messenger } to stdout")
    .addHelpText("after", `
The link works once and for 10 minutes; a new link replaces the old one. There is no link once Telegram has an owner.
The link is never printed: it is shown only in Picky's Hub, and with --open-here opened in Telegram on this Mac.
A request that began on the phone or in Telegram makes no link.
`)
    .action(async (options: { openHere?: boolean; json?: boolean }) => {
      await deps.run(async () => {
        await refuseRemoteCaller(deps, "no link was made");
        const snapshot = await runMessengerAction(deps, "messengerOwnerLink", options.openHere ? { openLinkOnMac: true } : {});
        if (!snapshot.ownerLink) {
          printResult(deps, options.json, { messenger: snapshot }, messengerLines(snapshot, deps.now()));
          deps.fail(noLinkReason(snapshot), 1);
        }
        printResult(deps, options.json, { messenger: snapshot }, messengerLines(snapshot, deps.now()));
      });
    });

  program
    .command("telegram-off")
    .description("Turn off Picky's Telegram channel. The bot token stays saved, so picky telegram-connect turns it on again.")
    .option("--json", "Emit { schemaVersion: 1, messenger } to stdout")
    .action(async (options: { json?: boolean }) => {
      await deps.run(async () => {
        const snapshot = await runMessengerAction(deps, "messengerOff");
        printResult(deps, options.json, { messenger: snapshot }, messengerLines(snapshot, deps.now()));
      });
    });
}
