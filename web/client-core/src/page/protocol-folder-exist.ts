/** Remembered folders that may be gone. */
export interface FolderExistCommands {
  /** `false` for one that is gone, is no folder, or is not among the remembered ones. */
  "folders.exist": { args: { cwds: string[] }; result: { exist: Record<string, boolean> } };
}
