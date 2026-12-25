/** How a file of a Pickle shows in a list (PickySessionArtifactsView.swift). Which links earn which service badge is the room's `artifact-links.ts`. */
import type { PickyArtifact } from "@src/protocol";
import { artifactTitle } from "../../room/policy/artifact-links";
import { homeRelative, openablePath, parentFolder, type PathPlace } from "./paths";

/** Newest first; files saved at the same time by id. Links and reports are the conversation tray's. */
export function fileArtifacts(artifacts: readonly PickyArtifact[]): PickyArtifact[] {
  return artifacts.filter((artifact) => artifact.kind === "file").sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || (a.id < b.id ? -1 : 1));
}

/** `missing`: the page looked and the file is gone. `unavailable`: there is no path to look at. */
export type FileAvailability = "available" | "missing" | "unavailable";

export interface FileRow { id: string; title: string; folder: string; path?: string; availability: FileAvailability }

export function fileRow(artifact: PickyArtifact, place: PathPlace, exists: (path: string) => boolean): FileRow {
  const path = artifact.path?.trim() ? openablePath(artifact.path.trim(), place) : undefined;
  return {
    id: artifact.id, title: artifactTitle(artifact), folder: path === undefined ? "" : homeRelative(parentFolder(path, place), place),
    ...(path === undefined ? {} : { path }), availability: path === undefined ? "unavailable" : exists(path) ? "available" : "missing",
  };
}
