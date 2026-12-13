/**
 * `?demo=1&state=share` (or `shareUnpaired`): what the service worker keeps when another app shares to Picky, put in
 * this browser's share cache as the service worker would (share-target.ts), so `/share?id=demo-share` reads it through
 * the same code. The demo has no service worker, so this stands in for Android's share sheet.
 */
import { saveShare } from "../share-target";

export const DEMO_SHARE_ID = "demo-share";

/** `unverified`: the origin was not confirmed, as a post another web page may have made (`shareUnverified`). */
export async function seedDemoShare(unverified = false): Promise<void> {
  if (!globalThis.caches) return;
  const icon = await fetch("/icons/icon-192.png").then((response) => (response.ok ? response.blob() : undefined)).catch(() => undefined);
  const files: File[] = [];
  if (icon) files.push(new File([icon], "screenshot.png", { type: "image/png" }));
  files.push(new File(["%PDF-1.4\n%%EOF\n"], "회의록.pdf", { type: "application/pdf" }));
  await saveShare(
    caches,
    DEMO_SHARE_ID,
    {
      title: "PWA 공유 대상 정리",
      text: "이 글 읽고 우리 앱에 맞는지 봐 줘",
      url: "https://developer.mozilla.org/docs/Web/Progressive_web_apps/Manifest/Reference/share_target",
      files,
      skipped: 0,
    },
    Date.now(),
    unverified,
  );
}
