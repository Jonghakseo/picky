/**
 * Before a window is destroyed its page hands over what its user typed last. A page keeps words back until typing pauses, and Electron
 * destroys a window without telling the page, so each one is asked and waited for, but not for long: Windows ends a program that keeps a
 * sign-out waiting.
 */
export const LAST_WORDS_MS = 1_000;

export class LastWords<Page> {
  private readonly waiting = new Map<Page, () => void>();

  /** `ask` sends the question; false when nobody is there to answer. */
  constructor(private readonly ask: (page: Page) => boolean) {}

  /** Resolves when every page answered or went, or after the time limit. */
  async from(pages: Iterable<Page>, limitMs = LAST_WORDS_MS): Promise<void> {
    const answers = [...pages].map((page) => new Promise<void>((resolve) => {
      const before = this.waiting.get(page);
      this.waiting.set(page, () => { before?.(); resolve(); });
      if (!this.ask(page)) this.settle(page);
    }));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(answers), new Promise((resolve) => { timer = setTimeout(resolve, limitMs); })]);
    clearTimeout(timer);
  }

  /** The page answered, or its window is gone. */
  settle(page: Page): void {
    const resolve = this.waiting.get(page);
    this.waiting.delete(page);
    resolve?.();
  }
}
