import type { NativePort } from "../native/port";
import { FakeContext, FakeKeys, FakeMicrophone, FakePlayback, FakeRecognizer, FakeSystemVoice } from "../voice/testing/fake-ports";

/** A native helper that hears, shows, and says what the test tells it to. */
export class FakeNative implements NativePort {
  readonly keys = new FakeKeys();
  readonly capture = new FakeMicrophone();
  readonly recognizer = new FakeRecognizer();
  readonly playback = new FakePlayback();
  readonly systemVoice = new FakeSystemVoice();
  readonly context = new FakeContext();
}
