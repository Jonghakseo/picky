/** `picky:platform` for the harness pages: Windows when the address says `platform=windows`, on whatever system the checks run. */
export function currentPlatform(): { ios: boolean; windows: boolean } {
  return { ios: false, windows: new URLSearchParams(location.search).get("platform") === "windows" };
}
