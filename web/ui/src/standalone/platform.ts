/** `picky:platform` (see layout.ts): what a page asks about the device. */

/**
 * `ios`: the system's own picker offers the camera, and the microphone permission is asked for elsewhere.
 * `windows`: the page shows the Windows wording (../desktop/platform-strings.ts). Every shell's web view names the system in its agent.
 */
export function currentPlatform(): { ios: boolean; windows: boolean } {
  return { ios: false, windows: /\bWindows\b/.test(globalThis.navigator?.userAgent ?? "") };
}
