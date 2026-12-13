import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { canReportArtifact } from "../application/file-artifacts.js";
import { REPORT_ARTIFACT_TOOL_NAME } from "../domain/artifacts.js";
import { writeFilePathFromRawArgs } from "./write-file-path.js";

export function createReportArtifactTool(): ToolDefinition {
  return defineTool({
    name: REPORT_ARTIFACT_TOOL_NAME,
    label: "Report file artifact",
    promptSnippet: "report_artifact: add a verified, user-facing file created by a script to the Pickle's results.",
    description: [
      "Show a finished file created by a script in this Pickle's results. Use only for a verified output you intend to give the user.",
      "Paired devices can access reported files. Never report inputs, secrets, scratch files or intermediate outputs.",
      "Files saved with write already appear automatically. Include a local Markdown link in your reply.",
    ].join(" "),
    parameters: Type.Object({
      path: Type.String({ minLength: 1, description: "File in this Pickle's working folder, ~/Documents, ~/Downloads or ~/Desktop." }),
    }),
    execute: async (_toolCallId, params, signal, _onUpdate, ctx) => {
      signal?.throwIfAborted();
      const path = writeFilePathFromRawArgs({ path: params.path }, ctx.cwd);
      if (!path || !await canReportArtifact(path, ctx.cwd)) {
        throw new Error("Report a supported, existing regular file in the working folder, Documents, Downloads or Desktop. Avoid links, hidden, build and temporary paths.");
      }
      signal?.throwIfAborted();
      return { content: [{ type: "text", text: `Reported file: ${path}` }], details: { reportedArtifactPath: path } };
    },
  });
}
