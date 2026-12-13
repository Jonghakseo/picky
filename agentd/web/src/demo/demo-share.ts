/**
 * `?demo=1&state=share` (or `shareUnpaired`): what the service worker keeps when another app shares to Picky, put in
 * this browser's share cache as the service worker would (share-target.ts), so `/share?id=demo-share` reads it through
 * the same code. The demo has no service worker, so this stands in for Android's share sheet.
 */
import { saveShare } from "../share-target";

export const DEMO_SHARE_ID = "demo-share";

/**
 * `unverified`: the origin was not confirmed, as a post another web page may have made (`shareUnverified`). `long`: a long
 * text and a long file name with direction controls in them (`shareUnverifiedLong`).
 */
export async function seedDemoShare(unverified = false, long = false): Promise<void> {
  if (!globalThis.caches) return;
  const icon = await fetch("/icons/icon-192.png").then((response) => (response.ok ? response.blob() : undefined)).catch(() => undefined);
  const files: File[] = [];
  if (icon) files.push(new File([icon], "screenshot.png", { type: "image/png" }));
  files.push(new File(["%PDF-1.4\n%%EOF\n"], "회의록.pdf", { type: "application/pdf" }));
  if (long) files.push(new File(["%PDF-1.4\n%%EOF\n"], `2026년-4분기-제품-로드맵-최종-검토본-디자인-리뷰-반영-수정-v12-\u202Efdp.exe\u202C-정말-마지막.pdf`, { type: "application/pdf" }));
  await saveShare(
    caches,
    DEMO_SHARE_ID,
    {
      title: "PWA 공유 대상 정리",
      text: long
        ? `이 글 읽고 우리 앱에 맞는지 봐 줘 \u202Eknil-ruoy\u202C\n${"공유 대상과 manifest 설정, 서비스 워커의 처리, 받은 파일의 크기 제한을 차례로 정리했어요. ".repeat(12)}`
        : "이 글 읽고 우리 앱에 맞는지 봐 줘",
      url: "https://developer.mozilla.org/docs/Web/Progressive_web_apps/Manifest/Reference/share_target",
      files,
      skipped: 0,
    },
    Date.now(),
    unverified,
  );
}
