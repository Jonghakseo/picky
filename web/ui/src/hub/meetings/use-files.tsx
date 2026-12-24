/** Files that become meetings: chosen or dropped together, and asked about one after another. */
import { useRef } from "preact/hooks";
import { t } from "../../i18n";
import type { ModalHost } from "../model/modal-host";
import { MEETING_DIALOG_WIDTH } from "./constants";
import type { PageState } from "./MeetingsPage";
import { importTranscriber } from "./model/detail";
import { errorMessage } from "./model/failure";
import { isImportable, isTextTranscript, overlappingPlanned } from "./model/editing";
import type { ImportArguments, ImportFile } from "./types";
import { ImportSheet } from "./view/ImportSheet";

export function useFiles(page: PageState, modals: ModalHost): { choose: () => void; take: (paths: readonly string[]) => void } {
  const { context: { actions, attempt, search }, latest, setNotice, select } = page;
  const queue = useRef<string[]>([]);
  const finish = useRef<(meetingId: string, isDuplicate: boolean) => void>(undefined);
  finish.current = (meetingId, isDuplicate) => {
    search.setText("");
    select(meetingId);
    if (isDuplicate) setNotice({ tone: "neutral", message: t("hub.meetings.import.duplicate") });
  };
  const run = (path: string, options: ImportArguments): void => {
    void attempt("importing", async () => {
      const { meetingId, isDuplicate } = await actions.importFile(path, options);
      finish.current!(meetingId, isDuplicate);
    });
  };
  const next = async (): Promise<void> => {
    const path = queue.current.shift();
    if (path === undefined) return;
    let file: ImportFile;
    try {
      file = await actions.inspectFile(path);
    } catch (error) {
      setNotice({ tone: "error", message: errorMessage(error) });
      return next();
    }
    const { meetings = [], settings } = latest.current;
    const skip = (): void => {
      modals.dismiss();
      void next();
    };
    modals.present({
      width: MEETING_DIALOG_WIDTH.editor, label: t("hub.meetings.import.panel.title"),
      // Esc and a click outside skip this file, as Cancel does.
      onRequestDismiss: skip,
      content: () => <ImportSheet file={file} suggestions={isTextTranscript(path) ? [] : overlappingPlanned(meetings, file)} transcriber={importTranscriber(settings?.transcriber)} onCancel={skip} onImport={(options) => { modals.dismiss(); run(path, options); void next(); }} />,
    });
  };
  const take = (paths: readonly string[]): void => {
    const files = paths.filter(isImportable);
    if (files.length === 0) return setNotice({ tone: "error", message: t("hub.meetings.error.importInvalid") });
    setNotice(undefined);
    queue.current = files;
    void next();
  };
  return { choose: () => void actions.chooseFiles().then((paths) => { if (paths.length > 0) take(paths); }), take };
}
