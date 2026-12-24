/** `picky:navigation` (see layout.ts): how the page's own "back" closes the sheet on top. */
export interface BackLayers {
  /** A sheet opened: "back" calls `onBack` until the returned layer closes. Only used while `currentWide()` is false. */
  open(onBack: () => void): { close(): void };
}

export const historyLayers: BackLayers = { open: () => ({ close: () => undefined }) };
