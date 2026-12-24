import { inspect } from "node:util";

const HIDDEN = "<hidden>";

/** A password on its way through an import. Printing, logging, or serializing what holds one shows `<hidden>`; `reveal` is the only way to it. */
export class HiddenText {
  readonly #text: string;

  constructor(text: string) {
    this.#text = text;
  }

  reveal(): string {
    return this.#text;
  }

  toString(): string {
    return HIDDEN;
  }

  toJSON(): string {
    return HIDDEN;
  }

  [inspect.custom](): string {
    return HIDDEN;
  }
}
