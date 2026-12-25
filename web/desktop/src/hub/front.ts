import { effect, signal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import type { HubHost } from "./host";

/** Whether this is the window the user works in: client-core then leaves out the notices of what the page shows (`hubIsInFront`). */
export function useFront({ source, shell }: HubHost): void {
  useEffect(() => {
    const hasFocus = signal(document.hasFocus());
    const read = (): void => { hasFocus.value = document.hasFocus(); };
    const noted = (event: Event): void => { hasFocus.value = event.type === "focus"; };
    addEventListener("focus", noted);
    addEventListener("blur", noted);
    document.addEventListener("visibilitychange", read);
    let told = false;
    const stop = effect(() => {
      const isFront = hasFocus.value && shell.isVisible.value;
      if (!source.linked.value) {
        // Another client-core knows nothing of it yet.
        told = false;
        return;
      }
      if (isFront === told) return;
      told = isFront;
      void source.command("hub.noteFront", { isFront });
    });
    return () => {
      stop();
      removeEventListener("focus", noted);
      removeEventListener("blur", noted);
      document.removeEventListener("visibilitychange", read);
    };
  }, []);
}
