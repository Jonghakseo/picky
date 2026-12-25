/** What the shell itself remembers: where its windows were, and the pages' local storage. */
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomicSync } from "@src/platform/atomic-file";
import type { Rect } from "./geometry";
import type { Log } from "./log";

interface State {
  frames: Record<string, Rect & { isMaximized?: boolean }>;
  storage: Record<string, Record<string, string>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isFrame = (value: unknown): value is Rect => isRecord(value) && [value.x, value.y, value.width, value.height].every((side) => Number.isFinite(side));

export class StateFile {
  private readonly state: State;

  constructor(private readonly file: string, private readonly log: Log) {
    this.state = this.read();
  }

  frame(window: string): State["frames"][string] | undefined {
    return this.state.frames[window];
  }

  setFrame(window: string, frame: State["frames"][string]): void {
    this.state.frames[window] = frame;
    this.write();
  }

  storage(page: string): Record<string, string> {
    return this.state.storage[page] ?? {};
  }

  setStorage(page: string, values: Record<string, string>): void {
    this.state.storage[page] = values;
    this.write();
  }

  private read(): State {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.log("shell state not read", { error: String(error) });
    }
    const { frames, storage } = isRecord(raw) ? raw : {};
    const texts = (value: unknown): value is Record<string, string> => isRecord(value) && Object.values(value).every((text) => typeof text === "string");
    return {
      frames: Object.fromEntries(Object.entries(isRecord(frames) ? frames : {}).filter((entry): entry is [string, Rect] => isFrame(entry[1]))),
      storage: Object.fromEntries(Object.entries(isRecord(storage) ? storage : {}).filter((entry): entry is [string, Record<string, string>] => texts(entry[1]))),
    };
  }

  private write(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileAtomicSync(this.file, JSON.stringify(this.state), { temporaryPath: `${this.file}.${process.pid}.tmp`, mode: 0o600 });
    } catch (error) {
      this.log("shell state not written", { error: String(error) });
    }
  }
}
