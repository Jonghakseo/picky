/**
 * The control that opened the file preview beside the room, so closing the preview with its ✕ or Esc gives focus back to
 * it, as a sheet does (web/ui/src/use-dialog.ts). The room stays mounted beside the preview, so the link is usually still there.
 */
let opener: HTMLElement | null = null;

export function rememberPreviewOpener(): void {
  const active = globalThis.document?.activeElement;
  opener = active instanceof HTMLElement && active !== document.body ? active : null;
}

export function restorePreviewOpener(): void {
  const held = opener;
  opener = null;
  if (held?.isConnected) held.focus({ preventScroll: true });
}
