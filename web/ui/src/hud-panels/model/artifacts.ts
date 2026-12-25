/** The file behind a report or a link that has no address (`PickyArtifactTrayPresentation.primaryAction`). Service badges are the room's `artifact-links.ts`. */
import type { PickyArtifact } from "@src/protocol";
import { openablePath, type PathPlace } from "./paths";

/** `missing`: the page looked and the file is gone. `unavailable`: there is no path to look at. */
export type FileAvailability = "available" | "missing" | "unavailable";

export function linkedFile(artifact: Pick<PickyArtifact, "path">, place: PathPlace, exists: (path: string) => boolean): { path?: string; availability: FileAvailability } {
  const path = artifact.path?.trim() ? openablePath(artifact.path.trim(), place) : undefined;
  return path === undefined ? { availability: "unavailable" } : { path, availability: exists(path) ? "available" : "missing" };
}
