/** What this shell does for client-core: Windows' part of `ShellPort` with Picky's own dialogs, windows and notices. */
import type { ShellPort } from "../../../web/client-core/src/shell/port";
import type { AppWindows } from "./app-windows";
import type { NoticeCenter } from "./notice-center";

type Own = "openWindow" | "showNotice" | "withdrawNotice" | "requestAttention" | "chooseFolder" | "chooseFile" | "chooseFiles";
export interface ShellParts {
  system: Omit<ShellPort, Own>;
  dialogs: Pick<ShellPort, "chooseFolder" | "chooseFile" | "chooseFiles">;
  windows: Pick<AppWindows, "showHub" | "showDocument" | "requestAttention">;
  notices: Pick<NoticeCenter, "show" | "withdraw">;
}

export function shellPort({ system, dialogs, windows, notices }: ShellParts): ShellPort {
  return {
    ...system,
    chooseFolder: dialogs.chooseFolder,
    chooseFile: dialogs.chooseFile,
    chooseFiles: dialogs.chooseFiles,
    openWindow: async (request) => {
      if (request.kind === "hub") return await windows.showHub(request);
      if (request.kind === "quickInput") throw new Error("This Picky has no Quick Input yet.");
      await windows.showDocument(request);
    },
    showNotice: (notice) => notices.show(notice),
    requestAttention: (isWanted) => windows.requestAttention(isWanted),
    withdrawNotice: (id) => notices.withdraw(id),
  };
}
