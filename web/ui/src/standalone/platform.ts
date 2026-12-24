/** `picky:platform` (see layout.ts): what the room asks about the device. */

/** `ios`: the system's own picker offers the camera, and the microphone permission is asked for elsewhere. */
export function currentPlatform(): { ios: boolean } {
  return { ios: false };
}
