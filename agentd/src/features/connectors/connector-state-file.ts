import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * What the daemon remembers about connectors that no credential store can say. Today that is one fact:
 * whether the user ever signed in to Notion through Picky. Pi's MCP store drops a Notion sign-in whose
 * client the server forgot, so "needs sign-in" alone cannot tell "never connected" from "must connect again".
 */
export interface ConnectorMemory {
  notionEverConnected(): boolean;
  setNotionEverConnected(value: boolean): void;
}

export class InMemoryConnectorMemory implements ConnectorMemory {
  constructor(private notion = false) {}
  notionEverConnected(): boolean { return this.notion; }
  setNotionEverConnected(value: boolean): void { this.notion = value; }
}

interface FileShape {
  notionEverConnected?: boolean;
}

export class FileConnectorMemory implements ConnectorMemory {
  constructor(private readonly path: string) {}

  notionEverConnected(): boolean {
    return this.read().notionEverConnected === true;
  }

  setNotionEverConnected(value: boolean): void {
    const next: FileShape = { ...this.read(), notionEverConnected: value };
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(temporary, this.path);
  }

  private read(): FileShape {
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as unknown;
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as FileShape : {};
    } catch {
      return {};
    }
  }
}
