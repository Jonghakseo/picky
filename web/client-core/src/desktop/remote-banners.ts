/**
 * The notices of remote access (`PickyRemotePairingAttention`): a device that waits for an answer, and a lock. A phone moves no window of this
 * computer, so while the Hub is not in front the user is told where to look, and nothing else happens.
 */
import type { z } from "zod";
import type { RemoteAccessAttentionEventSchema } from "@src/host/remote-access-protocol";
import type { Language } from "../settings";
import type { ShellNotice } from "../shell/port";

export type RemoteAttention = z.infer<typeof RemoteAccessAttentionEventSchema>["attention"];

/** In the words of the app's catalog; a test compares them. */
export const REMOTE_BANNER_TEXTS = {
  "settings.remote.pair.approval.banner.title": { en: "A device wants to connect", ko: "기기가 연결을 기다려요" },
  "settings.remote.pair.approval.banner.body": { en: "%1$@ · number %2$@. Connect or decline it in Picky Hub > Remote access.", ko: "%1$@ · 확인 숫자 %2$@. Picky Hub의 원격 접속에서 연결하거나 거절하세요." },
  "settings.remote.lock.by.device": { en: "Locked from %@", ko: "%@에서 잠갔어요" },
  "settings.remote.lock.by.telegram": { en: "Locked by the Telegram owner", ko: "Telegram 주인이 잠갔어요" },
  "settings.remote.lock.banner.title": { en: "Remote access was locked", ko: "원격 접속이 잠겼어요" },
  "settings.remote.lock.banner.body.who": { en: "%@. You can turn it back on in Picky Hub > Remote access.", ko: "%@. Picky Hub의 원격 접속에서 다시 켤 수 있어요." },
  "settings.remote.lock.banner.body": { en: "You can turn it back on in Picky Hub > Remote access.", ko: "Picky Hub의 원격 접속에서 다시 켤 수 있어요." },
} as const;

const PAIRING_ID = "remote-pairing-approval";
const LOCK_ID = "remote-access-locked";

/** What to show or to take down. */
export type RemoteBanner = { show: ShellNotice } | { withdraw: string };

export function remoteBanner(attention: RemoteAttention, language: Language): RemoteBanner {
  const text = (key: keyof typeof REMOTE_BANNER_TEXTS, ...values: string[]): string => {
    let next = 0;
    return REMOTE_BANNER_TEXTS[key][language].replace(/%(?:(\d)\$)?@/g, (_whole, place?: string) => values[place === undefined ? next++ : Number(place) - 1] ?? "");
  };
  const notice = (id: string, title: string, body: string): RemoteBanner => ({ show: { id, title, body, about: { kind: "remote" } } });
  switch (attention.kind) {
    case "pairingRequested": return notice(PAIRING_ID, text("settings.remote.pair.approval.banner.title"), text("settings.remote.pair.approval.banner.body", attention.deviceName, attention.confirmCode));
    case "pairingSettled": return { withdraw: PAIRING_ID };
    case "unlocked": return { withdraw: LOCK_ID };
    case "locked": {
      const { by } = attention;
      const who = by && (by.kind === "device" ? text("settings.remote.lock.by.device", by.name) : text("settings.remote.lock.by.telegram"));
      return notice(LOCK_ID, text("settings.remote.lock.banner.title"), who === undefined ? text("settings.remote.lock.banner.body") : text("settings.remote.lock.banner.body.who", who));
    }
  }
}
