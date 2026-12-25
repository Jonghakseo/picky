/** Gmail's setup (`PickyHubGmailSetupDialog`): a Pickle does it, or four steps that end with the client's file. */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { onRadioGroupKeyDown } from "../../../use-dialog";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, Spinner } from "../../components/buttons";
import { HubDropArea } from "../../components/drop";
import { HubModalHeader } from "../../components/modal";
import { HubBadgePill } from "../../components/states";
import { SmallLink } from "../../plugins/shared/parts";
import type { ClientOutcome } from "../model/connector-store";
import { manualSteps, readClientFile, type ClientFile } from "../model/gmail-setup";

type Method = "pickle" | "manual";
type FileState = { kind: "empty" | "checking" } | ClientOutcome;

export interface GmailDialogProps {
  startsWithSteps: boolean;
  onClose: () => void;
  onDelegate: () => void;
  onSubmit: (text: string) => Promise<ClientOutcome>;
  onConnect: () => void;
  /** The system's file dialog, in Downloads and for JSON files. Undefined when nothing was chosen. */
  onChooseFile: () => Promise<ClientFile | undefined>;
  onOpenUrl: (url: string) => void;
  /** The console pages of the steps. */
  loadSetup: () => Promise<Parameters<typeof manualSteps>[0]>;
}

function Choice({ onClose, onDelegate, onNext }: { onClose: () => void; onDelegate: () => void; onNext: () => void }): JSX.Element {
  const [method, setMethod] = useState<Method>("pickle");
  const options: { value: Method; title: string; detail: string; badge?: string }[] = [
    { value: "pickle", title: t("hub.connectors.gmail.setup.pickle.title"), detail: t("hub.connectors.gmail.setup.pickle.detail"), badge: t("hub.connectors.gmail.setup.recommended") }, { value: "manual", title: t("hub.connectors.gmail.setup.manual.title"), detail: t("hub.connectors.gmail.setup.manual.detail") },
  ];
  return (
    <>
      <HubModalHeader title={t("hub.connectors.gmail.setup.title")} onClose={onClose} />
      <p class="hp-form-intro">{t("hub.connectors.gmail.setup.subtitle")}</p>
      <section class="hi-box"><h3><Icon name="lock.shield" size={14} />{t("hub.connectors.gmail.why.title")}</h3><p>{t("hub.connectors.gmail.why.body")}</p><p>{t("hub.connectors.gmail.why.local")}</p></section>
      <div class="hi-methods" role="radiogroup" aria-label={t("hub.connectors.gmail.setup.title")} onKeyDown={onRadioGroupKeyDown}>
        {options.map(({ value, title, detail, badge }) => (
          <button key={value} type="button" role="radio" class="hi-method hb-focus" aria-checked={value === method} tabIndex={value === method ? 0 : -1} onClick={() => setMethod(value)}>
            {/* Not `HubRadio`: a card with a larger title and a tint (`PickyHubGmailSetupOption`), which only this dialog has. */}
            <Icon name={value === method ? "largecircle.fill.circle" : "circle"} size={17} /><span><span class="hi-method-title">{title}{badge && <HubBadgePill text={badge} />}</span><span>{detail}</span></span>
          </button>
        ))}
      </div>
      <div class="hp-buttons hp-end"><HubButton title={t("common.cancel")} role="secondary" onPress={onClose} /><HubButton title={method === "pickle" ? t("hub.connectors.gmail.setup.pickle.confirm") : t("hub.connectors.gmail.setup.next")} onPress={method === "pickle" ? onDelegate : onNext} /></div>
    </>
  );
}

/** Takes the file itself only: a web link that is dropped is refused, never fetched. */
function DropZone({ file, onFile, onChoose }: { file: FileState; onFile: (file: ClientFile | undefined) => void; onChoose: () => void }): JSX.Element {
  const look = { empty: { icon: "doc.badge.plus", tone: "tertiary" }, checking: { icon: "doc.badge.plus", tone: "tertiary" }, saved: { icon: "checkmark.circle.fill", tone: "success" }, rejected: { icon: "xmark.octagon.fill", tone: "danger" } } as const;
  const { icon, tone } = look[file.kind];
  return (
    <HubDropArea label={t("hub.connectors.gmail.file.drop")} layout="row" class={`hi-drop hi-drop-${file.kind}`} onFile={onFile}>
      <Icon name={icon} size={20} class={`hb-tone-${tone}`} />
      <div role="status">
        {file.kind === "saved" ? <><strong>{t("hub.connectors.gmail.file.saved")}</strong><span>{file.project ? t("hub.connectors.gmail.file.saved.project", file.project) : t("hub.connectors.gmail.file.saved.detail")}</span></>
          : <><strong class={file.kind === "rejected" ? "hb-tone-danger" : undefined}>{file.kind === "rejected" ? file.text : t("hub.connectors.gmail.file.drop")}</strong><SmallLink title={file.kind === "rejected" ? t("hub.connectors.gmail.file.chooseAgain") : t("hub.connectors.gmail.file.choose")} isEnabled={file.kind !== "checking"} onPress={onChoose} /></>}
      </div>
      {file.kind === "checking" && <Spinner size={16} />}
    </HubDropArea>
  );
}

function Steps({ onClose, onDelegate, onSubmit, onConnect, onChooseFile, onOpenUrl, loadSetup }: Omit<GmailDialogProps, "startsWithSteps">): JSX.Element {
  const [file, setFile] = useState<FileState>({ kind: "empty" });
  const [setup, setSetup] = useState<Parameters<typeof manualSteps>[0]>();
  useEffect(() => {
    let isGone = false;
    // Without them the steps still say what to do; only the links stay off.
    loadSetup().then((loaded) => { if (!isGone) setSetup(loaded); }, () => undefined);
    return () => { isGone = true; };
  }, []);
  const submit = async (dropped: ClientFile | undefined): Promise<void> => {
    if (file.kind === "checking") return;
    setFile({ kind: "checking" });
    const read = await readClientFile(dropped);
    setFile("refusal" in read ? { kind: "rejected", text: read.refusal } : await onSubmit(read.text));
  };
  return (
    <>
      <HubModalHeader title={t("hub.connectors.gmail.manual.title")} onClose={onClose} />
      <p class="hp-form-intro">{t("hub.connectors.gmail.manual.subtitle")}</p>
      <ol class="hi-steps">{manualSteps(setup).map(({ title, detail, page }) => <li key={title}><div><strong>{title}</strong><span>{detail}</span></div><SmallLink title={t("hub.connectors.gmail.manual.openConsole")} label={t("hub.connectors.action.accessibility", title, t("hub.connectors.gmail.manual.openConsole"))} icon="arrow.up.right" isLink isEnabled={page !== undefined} onPress={() => { if (page !== undefined) onOpenUrl(page); }} /></li>)}</ol>
      <DropZone file={file} onFile={(dropped) => void submit(dropped)} onChoose={() => void onChooseFile().then((chosen) => { if (chosen) void submit(chosen); })} />
      <div class="hp-dialog-buttons"><SmallLink title={t("hub.connectors.gmail.manual.switchToPickle")} onPress={onDelegate} /><span class="hp-space" /><HubButton title={t("common.cancel")} role="secondary" onPress={onClose} /><HubButton title={t("hub.connectors.gmail.manual.connect")} isEnabled={file.kind === "saved"} onPress={onConnect} /></div>
    </>
  );
}

export function GmailDialog({ startsWithSteps, ...actions }: GmailDialogProps): JSX.Element {
  const [showsSteps, setShowsSteps] = useState(startsWithSteps);
  return <div class="hp-form">{showsSteps ? <Steps {...actions} /> : <Choice onClose={actions.onClose} onDelegate={actions.onDelegate} onNext={() => setShowsSteps(true)} />}</div>;
}
