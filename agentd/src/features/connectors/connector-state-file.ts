import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { renameWithRetrySync } from "../../platform/atomic-file.js";

/**
 * What the daemon remembers about connectors that no credential store can say.
 * - Whether the user ever signed in to Notion through Picky. Pi's MCP store drops a Notion sign-in whose
 *   client the server forgot, so "needs sign-in" alone cannot tell "never connected" from "must connect again".
 * - The user's choice to be asked before each Gmail action. It is a preference, not a credential, so it
 *   survives a disconnect. Off until the user turns it on; an unreadable file counts as on.
 */
export interface ConnectorMemory {
  notionEverConnected(): boolean;
  setNotionEverConnected(value: boolean): void;
  googleConfirmGmail(): boolean;
  setGoogleConfirmGmail(value: boolean): void;
}

export class InMemoryConnectorMemory implements ConnectorMemory {
  constructor(private notion = false, private confirmGmail = false) {}
  notionEverConnected(): boolean { return this.notion; }
  setNotionEverConnected(value: boolean): void { this.notion = value; }
  googleConfirmGmail(): boolean { return this.confirmGmail; }
  setGoogleConfirmGmail(value: boolean): void { this.confirmGmail = value; }
}

interface FileShape {
  notionEverConnected?: boolean;
  googleConfirmGmail?: boolean;
}

export class FileConnectorMemory implements ConnectorMemory {
  constructor(private readonly path: string) {}

  notionEverConnected(): boolean {
    return this.read().shape.notionEverConnected === true;
  }

  setNotionEverConnected(value: boolean): void {
    this.write({ ...this.read().shape, notionEverConnected: value });
  }

  googleConfirmGmail(): boolean {
    const { shape, readable } = this.read();
    // A file that exists but cannot be read says nothing about the user's choice, so ask.
    return readable ? shape.googleConfirmGmail === true : true;
  }

  setGoogleConfirmGmail(value: boolean): void {
    this.write({ ...this.read().shape, googleConfirmGmail: value });
  }

  private write(next: FileShape): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`);
    renameWithRetrySync(temporary, this.path);
  }

  /** A missing file is a fresh install and readable. Any other failure, or content that is not an object, is not. */
  private read(): { shape: FileShape; readable: boolean } {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (error) {
      return { shape: {}, readable: (error as NodeJS.ErrnoException).code === "ENOENT" };
    }
    try {
      const parsed = JSON.parse(text) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return { shape: parsed as FileShape, readable: true };
    } catch {
      // Falls through to the unreadable result.
    }
    return { shape: {}, readable: false };
  }
}
