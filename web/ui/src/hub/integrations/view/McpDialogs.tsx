/** Adding a server, reviewing a proposal, and editing one (`PickyHubMcpAddServerDialog`, `PickyHubMcpEditServerDialog`). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, HubTextLink } from "../../components/buttons";
import { HubTextArea, HubTextField, TEXT_INSETS } from "../../components/fields";
import { HubModalHeader } from "../../components/modal";
import { HubInlineStatus } from "../../components/states";
import { HubSegments } from "../../components/toggles";
import { LabeledField } from "../../plugins/shared/parts";
import { DOT } from "../../plugins/shared/text";
import { mcpState, type McpProposal, type McpScope, type McpServer } from "../model/mcp";
import { formText, parsePasted, readForm, type EntryForm } from "../model/mcp-draft";
import type { McpModel } from "../model/mcp-store";
import { JsonBox, Pairs, ScopeRow } from "./mcp-parts";
import { ProposalFlow, type FlowPhase } from "./ProposalFlow";

interface Seed {
  name: string;
  json: string;
}

function PasteForm({ model, seed, onClose }: { model: McpModel; seed?: Seed; onClose: () => void }): JSX.Element {
  const [name, setName] = useState(seed?.name ?? "");
  const [json, setJson] = useState(seed?.json ?? "");
  const [scope, setScope] = useState<McpScope>("all");
  const [error, setError] = useState<string>();
  const [isAdding, setAdding] = useState(false);
  const submit = async (): Promise<void> => {
    if (isAdding) return;
    const parsed = parsePasted(name, json);
    if ("error" in parsed) return setError(parsed.error);
    setError(undefined);
    setAdding(true);
    const failure = await model.add(parsed.servers, scope);
    setAdding(false);
    if (failure === undefined) onClose();
    else setError(failure);
  };
  return (
    <>
      <LabeledField title={t("hub.mcp.add.name")} hint={t("hub.mcp.add.name.hint")}><HubTextField label={t("hub.mcp.add.name")} value={name} placeholder="sentry" isMonospaced onInput={setName} onSubmit={() => void submit()} /></LabeledField>
      <LabeledField title={t("hub.mcp.add.config")} hint={t("hub.mcp.add.config.hint")}><JsonBox label={t("hub.mcp.add.config")} value={json} onInput={setJson} /></LabeledField>
      <ScopeRow scope={scope} onChange={setScope} />
      {error !== undefined && <HubInlineStatus tone="error" message={error} />}
      <div class="hp-buttons hp-end"><HubButton title={t("common.cancel")} role="secondary" isEnabled={!isAdding} onPress={onClose} /><HubButton title={t("hub.mcp.add.confirm")} isBusy={isAdding} onPress={() => void submit()} /></div>
    </>
  );
}

const SERVICES = ["Sentry", "Linear", "GitHub", "Figma"];
const REQUEST_HEIGHT = { least: 84, most: 160 } as const;

function AskForm({ model, text, onText, onSent, onClose }: { model: McpModel; text: string; onText: (text: string) => void; onSent: (since: number) => void; onClose: () => void }): JSX.Element {
  const [error, setError] = useState<string>();
  const [isSending, setSending] = useState(false);
  const send = async (): Promise<void> => {
    setSending(true);
    setError(undefined);
    const since = Date.now();
    const failure = await model.ask({ kind: "add", text: text.trim() });
    setSending(false);
    if (failure === undefined) onSent(since);
    else setError(failure);
  };
  return (
    <>
      <LabeledField title={t("hub.mcp.ask.label")}>
        <HubTextArea label={t("hub.mcp.ask.label")} value={text} placeholder={t("hub.mcp.ask.placeholder")} heights={[REQUEST_HEIGHT.least - TEXT_INSETS, REQUEST_HEIGHT.most - TEXT_INSETS]} onInput={onText} />
        <div class="hi-examples-chips">{SERVICES.map((name) => <button key={name} type="button" class="hi-chip hb-focus" onClick={() => onText(t("hub.mcp.ask.example", name))}>{name}</button>)}</div>
      </LabeledField>
      <HubInlineStatus tone="neutral" message={t("hub.mcp.ask.hint")} />
      {error !== undefined && <HubInlineStatus tone="error" message={error} />}
      <div class="hp-buttons hp-end"><HubButton title={t("common.cancel")} role="secondary" isEnabled={!isSending} onPress={onClose} /><HubButton title={t("hub.mcp.ask.send")} isBusy={isSending} isEnabled={text.trim() !== ""} onPress={() => void send()} /></div>
    </>
  );
}

export function AddDialog({ model, seed: firstSeed, onClose }: { model: McpModel; /** A proposal to finish by hand. */ seed?: Seed; onClose: () => void }): JSX.Element {
  const [tab, setTab] = useState<"ask" | "manual">(model.canAsk && !firstSeed ? "ask" : "manual");
  const [flow, setFlow] = useState<FlowPhase>();
  const [text, setText] = useState("");
  const [seed, setSeed] = useState(firstSeed);
  return (
    <div class="hp-form hp-form-spaced">
      <HubModalHeader title={t("hub.mcp.add.title")} onClose={onClose} />
      {flow ? <ProposalFlow model={model} start={flow} request={text.trim()} onAskAgain={() => setFlow(undefined)} onOpenAsJson={({ name }, json) => { setSeed({ name, json }); setTab("manual"); setFlow(undefined); }} onClose={onClose} /> : (
        <>
          {model.canAsk && !firstSeed && <HubSegments size="large" label={t("hub.mcp.add.title")} options={[{ value: "ask", title: t("hub.mcp.tab.ask"), icon: "sparkles" }, { value: "manual", title: t("hub.mcp.tab.manual"), icon: "curlybraces" }]} value={tab} onChange={setTab} />}
          {tab === "ask" ? <AskForm model={model} text={text} onText={setText} onSent={(since) => setFlow({ kind: "waiting", since })} onClose={onClose} /> : <PasteForm key={seed?.json} model={model} seed={seed} onClose={onClose} />}
        </>
      )}
    </div>
  );
}

/** Opened from a proposal's card. */
export function ReviewDialog({ model, proposal, onClose }: { model: McpModel; proposal: McpProposal; onClose: () => void }): JSX.Element {
  const [byHand, setByHand] = useState<{ server?: McpServer; seed: Seed }>();
  if (byHand?.server) return <EditDialog model={model} server={byHand.server} startJson={byHand.seed.json} onClose={onClose} />;
  if (byHand) return <AddDialog model={model} seed={byHand.seed} onClose={onClose} />;
  return (
    <div class="hp-form hp-form-spaced">
      <HubModalHeader title={proposal.kind === "add" ? t("hub.mcp.add.title") : t("hub.mcp.edit.title", proposal.name)} onClose={onClose} />
      <ProposalFlow
        model={model} start={{ kind: "review", proposal: proposal.id }} onClose={onClose}
        // A change goes on in the server's own editor, an addition in the paste form.
        onOpenAsJson={({ kind, name }, json) => setByHand({ server: kind === "update" ? model.state.peek().servers.find((server) => server.name === name) : undefined, seed: { name, json } })}
      />
    </div>
  );
}

const ARGS_HEIGHT = 72;
function EntryFields({ form, onChange }: { form: EntryForm; onChange: (form: EntryForm) => void }): JSX.Element {
  if (form.isRemote) {
    return (
      <>
        <LabeledField title={t("hub.mcp.edit.url")}><HubTextField label={t("hub.mcp.edit.url")} value={form.url} isMonospaced onInput={(url) => onChange({ ...form, url })} /></LabeledField>
        <LabeledField title={t("hub.mcp.edit.headers")} hint={t("hub.mcp.edit.headers.hint")}><Pairs pairs={form.headers} addTitle={t("hub.mcp.edit.headers.add")} onChange={(headers) => onChange({ ...form, headers })} /></LabeledField>
      </>
    );
  }
  return (
    <>
      <LabeledField title={t("hub.mcp.edit.command")}><HubTextField label={t("hub.mcp.edit.command")} value={form.command} isMonospaced onInput={(command) => onChange({ ...form, command })} /></LabeledField>
      <LabeledField title={t("hub.mcp.edit.args")} hint={t("hub.mcp.edit.args.hint")}><JsonBox label={t("hub.mcp.edit.args")} value={form.args} least={ARGS_HEIGHT} onInput={(args) => onChange({ ...form, args })} /></LabeledField>
      <LabeledField title={t("hub.mcp.edit.env")} hint={t("hub.mcp.edit.secret.hint")}><Pairs pairs={form.env} addTitle={t("hub.mcp.edit.env.add")} onChange={(env) => onChange({ ...form, env })} /></LabeledField>
    </>
  );
}

export function EditDialog({ model, server, startJson, onClose }: { model: McpModel; server: McpServer; /** Opens as text: a proposal to finish by hand. */ startJson?: string; onClose: () => void }): JSX.Element {
  const [json, setJson] = useState(startJson ?? server.configJson ?? "{}");
  const [form, setForm] = useState<EntryForm | undefined>(() => readForm(json));
  const [showsJson, setShowsJson] = useState(startJson !== undefined || form === undefined);
  const [scope, setScope] = useState(server.pickyScope);
  const [text, setText] = useState("");
  const [flow, setFlow] = useState<FlowPhase>();
  const [error, setError] = useState<string>();
  const [work, setWork] = useState<"saving" | "sending">();
  const { name } = server;

  const switchView = (): void => {
    setError(undefined);
    if (showsJson) {
      const read = readForm(json);
      if (!read) return setError(t("hub.mcp.add.error.json"));
      setForm(read);
    } else setJson(formText(form!));
    setShowsJson(!showsJson);
  };
  const save = async (): Promise<void> => {
    setError(undefined);
    setWork("saving");
    const failure = await model.save(server, showsJson ? json : formText(form!), scope);
    setWork(undefined);
    if (failure === undefined) onClose();
    else setError(failure);
  };
  const send = async (): Promise<void> => {
    if (text.trim() === "" || work) return;
    setError(undefined);
    setWork("sending");
    const since = Date.now();
    const failure = await model.ask({ kind: "edit", server: name, text: text.trim() });
    setWork(undefined);
    if (failure === undefined) setFlow({ kind: "waiting", since, server: name });
    else setError(failure);
  };
  const meta = [form?.isRemote ? t("hub.mcp.edit.meta.http") : t("hub.mcp.edit.meta.stdio"), mcpState(server).text].join(DOT);
  return (
    <div class="hp-form hp-form-spaced">
      <HubModalHeader title={t("hub.mcp.edit.title", name)} meta={meta} onClose={onClose} />
      {flow ? <ProposalFlow model={model} start={flow} request={text.trim()} onAskAgain={() => setFlow(undefined)} onOpenAsJson={(_, next) => { setJson(next); setShowsJson(true); setFlow(undefined); }} onClose={onClose} /> : (
        <>
          {model.canAsk && <div class="hi-ask-bar"><Icon name="sparkles" size={14} class="hb-tone-action" /><HubTextField label={t("hub.mcp.edit.ask.placeholder")} placeholder={t("hub.mcp.edit.ask.placeholder")} value={text} onInput={setText} onSubmit={() => void send()} /><HubButton title={t("hub.mcp.edit.ask.send")} role="secondary" isBusy={work === "sending"} isEnabled={text.trim() !== ""} onPress={() => void send()} /></div>}
          {!form && <HubInlineStatus tone="neutral" message={t("hub.mcp.edit.invalidJSONNote")} />}
          {showsJson ? <LabeledField title={t("hub.mcp.edit.json")} hint={t("hub.mcp.edit.json.hint")}><JsonBox label={t("hub.mcp.edit.json")} value={json} onInput={setJson} /></LabeledField> : <EntryFields form={form!} onChange={setForm} />}
          <ScopeRow scope={scope} onChange={setScope} />
          <HubInlineStatus tone="neutral" message={t("hub.mcp.edit.reconnectNote")} />
          {error !== undefined && <HubInlineStatus tone="error" message={error} />}
          <div class="hp-dialog-buttons"><HubTextLink title={showsJson ? t("hub.mcp.edit.showForm") : t("hub.mcp.edit.showJSON")} onPress={switchView} /><span class="hp-space" /><HubButton title={t("common.cancel")} role="secondary" isEnabled={work !== "saving"} onPress={onClose} /><HubButton title={t("hub.mcp.edit.save")} isBusy={work === "saving"} onPress={() => void save()} /></div>
        </>
      )}
    </div>
  );
}
