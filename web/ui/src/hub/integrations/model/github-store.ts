/** The GitHub card's and the response styles' state (`PickyGithubConnectorStore`, `PickyGithubResponseStyleStore`). */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { GithubErrorCode, GithubResponseStylesUpdatedEvent } from "@src/host/github/protocol";
import { settled, type Result } from "../../plugins/shared/result";
import { devicePage, type GithubRefusal, type GithubUpdate } from "./github-card";
import type { ResponseStyle, StyleSave } from "./github-styles";

type StylesUpdate = Pick<GithubResponseStylesUpdatedEvent, "revision" | "styles">;
type Answer = Promise<Result<void, GithubErrorCode>>;

export interface GithubPort {
  /** Looks at `gh` and its login again. */
  refresh(): Answer;
  install(): Answer;
  cancelInstall(): Answer;
  login(): Answer;
  cancelLogin(): Answer;
  addScopes(): Answer;
  setWatching(isOn: boolean): Answer;
  /** The changed list arrives before the answer. */
  saveStyle(style: StyleSave): Answer;
  deleteStyle(id: string): Answer;
  resetStyle(id: string): Answer;
  /** The Host's header for an example pull request, and whether it is one. */
  previewStyle(instruction: string): Promise<Result<StylePreview>>;
  copy(text: string): void;
  openUrl(url: string): void;
}

export interface StylePreview {
  context: string;
  isExample: boolean;
}

export interface GithubState {
  update?: GithubUpdate;
  /** The switch as the user left it, until the Host's state says the same. */
  watching?: boolean;
  refusal?: GithubRefusal;
  styles: readonly ResponseStyle[];
  /** The editor that another window asked for: a style's, or a new one's. */
  editor?: { style?: string };
}

export interface GithubModel {
  state: ReadonlySignal<GithubState>;
  port: GithubPort;
  receive(update: GithubUpdate): void;
  receiveStyles(update: StylesUpdate): void;
  /** The connection to the Host came or went: nothing it said still holds. */
  connectionChanged(): void;
  refresh(isForced?: boolean): void;
  run(command: "install" | "cancelInstall" | "login" | "cancelLogin" | "addScopes"): void;
  setWatching(isOn: boolean): void;
  copyCodeAndOpen(): void;
  requestEditor(style?: string): void;
  takeEditorRequest(): { style?: string } | undefined;
}

/** A look costs the Host a process and a network call. */
const REFRESH_GAP_MS = 5_000;

export function createGithub(port: GithubPort, now: () => number = Date.now): GithubModel {
  const state = signal<GithubState>({ styles: [] });
  const set = (part: Partial<GithubState>): void => { state.value = { ...state.peek(), ...part }; };
  let lookedAt: number | undefined;
  let [revision, stylesRevision] = [-1, -1];
  const ask = async (command: () => Answer, isReported = true): Promise<void> => {
    if (isReported) set({ refusal: undefined });
    const result = await settled(command());
    if (result.ok || !isReported) return;
    const code = result.failure.kind === "rejected" ? result.failure.code : undefined;
    set({ watching: undefined, refusal: code === "githubBusy" || code === "githubToolMissing" || code === "githubNotSignedIn" ? code : "other" });
  };
  return {
    state, port,
    receive(update) {
      if (update.revision < revision) return;
      revision = update.revision;
      // A state from before the user's choice, such as a download's progress, does not move the switch back.
      set({ update, refusal: undefined, ...(state.peek().watching === update.watching ? { watching: undefined } : {}) });
    },
    receiveStyles(update) {
      if (update.revision < stylesRevision) return;
      stylesRevision = update.revision;
      set({ styles: update.styles });
    },
    connectionChanged() {
      [revision, stylesRevision, lookedAt] = [-1, -1, undefined];
      set({ update: undefined, watching: undefined, refusal: undefined, styles: [] });
    },
    refresh(isForced = false) {
      const { update } = state.peek();
      if (update?.state === "installing" || update?.state === "signingIn") return;
      if (!isForced && lookedAt !== undefined && now() - lookedAt < REFRESH_GAP_MS) return;
      lookedAt = now();
      // A look nobody asked for does not report its failure.
      void ask(port.refresh, isForced);
    },
    run: (command) => void ask(port[command]),
    setWatching(isOn) {
      set({ watching: isOn });
      void ask(() => port.setWatching(isOn));
    },
    copyCodeAndOpen() {
      const session = state.peek().update?.loginSession;
      const page = devicePage(session);
      if (session?.code === undefined || page === undefined) return;
      port.copy(session.code);
      port.openUrl(page);
    },
    requestEditor: (style) => set({ editor: style === undefined ? {} : { style } }),
    takeEditorRequest() {
      const { editor } = state.peek();
      if (editor) set({ editor: undefined });
      return editor;
    },
  };
}
