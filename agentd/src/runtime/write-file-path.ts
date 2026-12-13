import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { REPORT_ARTIFACT_TOOL_NAME } from "../domain/artifacts.js";
import { asRecord, stringValue } from "./pi-sdk-runtime-helpers.js";
import type { RuntimeEvent } from "./types.js";

export function writeFilePathFromRawArgs(args: unknown, cwd: string): string | undefined {
  const rawArgs = asRecord(args);
  const rawPath = stringValue(rawArgs.path)
    ?? stringValue(rawArgs.file_path)
    ?? stringValue(rawArgs.filePath)
    ?? stringValue(rawArgs.file);
  if (!rawPath || rawPath.includes("\0")) return undefined;
  const expanded = rawPath === "~" || rawPath.startsWith("~/")
    ? `${homedir()}${rawPath.slice(1)}`
    : rawPath;
  return resolve(isAbsolute(expanded) ? expanded : cwd, expanded);
}

export interface WriteFileMetadata {
  filePath: string;
  fileExistedBefore: boolean;
}

const FILE_MUTATION_TOOL_NAMES = new Set(["write", "edit"]);

/**
 * Remembers, per `write`/`edit` tool call, which file it targets and whether that file existed
 * when the call started, so the finished call can report a created or modified file.
 */
export class WriteFileMetadataTracker {
  private readonly byToolCallId = new Map<string, WriteFileMetadata>();

  forToolEvent(event: Record<string, unknown>, runtimeEvent: Extract<RuntimeEvent, { type: "tool" }>, cwd: string): WriteFileMetadata | undefined {
    if (runtimeEvent.name === REPORT_ARTIFACT_TOOL_NAME && runtimeEvent.status === "succeeded") {
      // Only the tool's structured result, never an argument preview or a path mentioned by a script.
      const filePath = stringValue(asRecord(asRecord(event.result).details).reportedArtifactPath);
      return filePath ? { filePath, fileExistedBefore: true } : undefined;
    }
    if (!FILE_MUTATION_TOOL_NAMES.has(runtimeEvent.name)) return undefined;
    if (runtimeEvent.status === "running") {
      const existing = this.byToolCallId.get(runtimeEvent.toolCallId);
      if (event.type !== "tool_execution_start") return existing;
      const filePath = writeFilePathFromRawArgs(event.args, cwd);
      if (!filePath) return undefined;
      const metadata = { filePath, fileExistedBefore: existsSync(filePath) };
      this.byToolCallId.set(runtimeEvent.toolCallId, metadata);
      return metadata;
    }
    const metadata = this.byToolCallId.get(runtimeEvent.toolCallId);
    this.byToolCallId.delete(runtimeEvent.toolCallId);
    return metadata;
  }
}
