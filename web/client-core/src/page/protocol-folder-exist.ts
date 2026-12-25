/** Remembered folders that may be gone. */
export interface FolderExistCommands {
  /** `false` for one that is gone, is no folder, does not answer, or is not among the remembered ones. One that is left out could not be asked in time. */
  "folders.exist": { args: { cwds: string[] }; result: { exist: Record<string, boolean> } };
}
