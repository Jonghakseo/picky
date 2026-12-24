/**
 * What a refused bind on 127.0.0.1 means. Windows keeps port ranges for Hyper-V, WSL, and Docker and answers `EACCES` for a port in one
 * (audit HP-11). Elsewhere `EACCES` is a privileged port, which says nothing about who holds it.
 */
export function isReservedPortError(error: NodeJS.ErrnoException, platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" && error.code === "EACCES";
}
