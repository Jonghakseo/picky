/**
 * The boundary between the messenger common layer and one platform adapter
 * (docs/remote-messenger-plan.md, "어댑터 경계").
 *
 * An adapter does platform I/O only: it turns platform events into
 * `MessengerInbound`, sends and edits text, draws buttons, and reports its
 * connection. Who may talk, commands, questions, turn matching, ordering,
 * duplicate suppression, and notifications are decided by `MessengerChannel`,
 * so a Slack adapter can join without touching that layer.
 */
import type { PickyReplyReference } from "../../protocol-reply-reference.js";
import type { MessengerChannelIdWire, MessengerFailureCode } from "../../remote/hub-protocol.js";

export type MessengerChannelId = MessengerChannelIdWire;

/** `private` is a one-to-one conversation with the bot (a Telegram private chat, a Slack DM). */
export type MessengerChatType = "private" | "group" | "channel" | "other";

export interface MessengerSender {
  /** Immutable platform user id (Telegram `from.id`), as a string. */
  id: string;
  displayName: string;
  username?: string;
  isBot: boolean;
  /** BCP 47-ish language the platform reports for the user, used only to pick the reply language. */
  languageCode?: string;
}

export type MessengerAttachment =
  /** `ref` is the adapter's own handle (Telegram `file_id`); only the adapter can resolve it. */
  | { kind: "photo"; ref: string; bytes?: number }
  /** A voice memo (Telegram `voice`, OGG Opus). Other audio and round videos are `other`. */
  | { kind: "voice"; ref: string; durationSeconds?: number; bytes?: number }
  | { kind: "other" };

/** An attachment the adapter can download. */
export type MessengerDownloadable = Extract<MessengerAttachment, { kind: "photo" | "voice" }>;

/** One command in the messenger's own command menu (Telegram `setMyCommands`). */
export interface MessengerMenuCommand {
  name: string;
  description: string;
}

/** The menu in one language; no `language` is the default every other language falls back to. */
export interface MessengerCommandMenu {
  language?: string;
  commands: MessengerMenuCommand[];
}

interface InboundBase {
  /** Unique per platform event; the common layer drops a repeat. */
  eventId: string;
  chatId: string;
  chatType: MessengerChatType;
  sender: MessengerSender;
}

export type MessengerInbound =
  | (InboundBase & {
    kind: "message";
    text?: string;
    attachments: MessengerAttachment[];
    /** Forwarded from someone else, or posted on behalf of a channel. */
    forwarded: boolean;
    /** An edit of an earlier message. */
    edited: boolean;
    /** When the person sent it (Telegram `message.date`), when the platform says. */
    sentAtMs?: number;
    /** The earlier message this one replies to: the bot's (`assistant`) or the person's own (`user`), with the quoted words. */
    replyTo?: PickyReplyReference;
  })
  | (InboundBase & {
    kind: "button";
    /** What the adapter needs to acknowledge the press. */
    callbackId: string;
    /** The message the button sits on, when the platform says. */
    messageId?: string;
    data: string;
  });

export interface MessengerButton {
  label: string;
  /** At most 64 bytes (Telegram's limit, the smallest known). */
  data: string;
}

export interface MessengerOutbound {
  text: string;
  /** `markdown` lets the adapter render a safe subset and fall back to plain text. */
  format: "markdown" | "plain";
  /** Rows of buttons; empty or absent removes any the message had. */
  buttons?: MessengerButton[][];
}

export interface MessengerCapabilities {
  buttons: boolean;
  editMessages: boolean;
  threads: boolean;
  files: boolean;
  typingIndicator: boolean;
  /** The platform's hard limit for one message, in characters. */
  maxTextLength: number;
  /** What the common layer splits a reply into, leaving room for markup the adapter adds. */
  chunkLength: number;
}

export interface MessengerAccount {
  id: string;
  name: string;
  username?: string;
}

export type MessengerConnection =
  | { state: "connecting" }
  | { state: "connected" }
  | { state: "reconnecting"; reason: MessengerFailureCode; retryAt: string }
  | { state: "failed"; reason: MessengerFailureCode };

/** What the common layer gives an adapter while it runs. */
export interface MessengerAdapterHost {
  /** The account behind the credential, once the platform confirmed it. Resolves after the channel loaded that account's state. */
  account(account: MessengerAccount): Promise<void>;
  connection(connection: MessengerConnection): void;
  /** Where the adapter left off receiving, saved for the account `account` named. */
  readCursor(): string | undefined;
  /** Saved before the events up to it are handed over, so a restart never hands them over again. */
  writeCursor(cursor: string): Promise<void>;
  /** One event. The adapter awaits it, so events reach the common layer in platform order. */
  receive(event: MessengerInbound): Promise<void>;
  /** The commands to list in the platform's command menu, where it has one. */
  commandMenu(): MessengerCommandMenu[];
}

export interface MessengerDownload {
  bytes: Buffer;
  name?: string;
  mime: string;
}

export interface MessengerAdapter {
  readonly channel: MessengerChannelId;
  readonly capabilities: MessengerCapabilities;
  start(host: MessengerAdapterHost): void;
  /** Stops receiving and cancels retries; resolves once the receive loop has ended. */
  stop(): Promise<void>;
  sendText(chatId: string, message: MessengerOutbound): Promise<{ messageId: string }>;
  editText(chatId: string, messageId: string, message: MessengerOutbound): Promise<void>;
  /** Acknowledges a button press; `notice` is a short toast where the platform has one. */
  answerButton(callbackId: string, notice?: string): Promise<void>;
  sendTyping(chatId: string): Promise<void>;
  download(attachment: MessengerDownloadable, maxBytes: number): Promise<MessengerDownload>;
}
