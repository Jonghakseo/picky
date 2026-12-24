/** The service cards (`PickyHubConnectorsSection`). */
import type { ComponentChildren, JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { Mark, type MarkName } from "../../../icon/Mark";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubBadgePill, HubInlineStatus } from "../../components/states";
import { HubSwitch } from "../../components/toggles";
import { IconTile, StateLabel } from "../../plugins/shared/parts";
import { actionRole, actionTitle, CONNECTOR_MARK, connectorSummary, CONNECTOR_TITLE, serviceTitle, type CardLabel, type ConnectorAction, type ConnectorCard as Card, type ConnectorId, type Examples } from "../model/connectors";

export function CardHeader({ mark, title, label, meta }: { mark: MarkName; title: string; label?: CardLabel; meta: string }): JSX.Element {
  return (
    <header class="hi-card-header">
      <span class="hi-logo" aria-hidden="true"><Mark name={mark} size={22} /></span>
      <div><h3>{title}</h3>{label ? <StateLabel icon={label.icon} tone={label.tone} text={label.text} label={label.spoken} /> : <p>{meta}</p>}</div>
    </header>
  );
}

/** A switch with its explanation, inside a card. */
export function CardSwitch({ title, detail, isOn, isEnabled = true, onChange }: { title: string; detail: string; isOn: boolean; isEnabled?: boolean; onChange: (isOn: boolean) => void }): JSX.Element {
  return <div class="hi-switch"><div><strong>{title}</strong><p>{detail}</p></div><HubSwitch label={title} hint={detail} isOn={isOn} isEnabled={isEnabled} onChange={onChange} /></div>;
}
export const CardButtons = ({ children }: { children: ComponentChildren }): JSX.Element => <div class="hi-card-buttons">{children}</div>;

/** What could be asked. Connected, a press writes it into the conversation's field; before that it only says what connecting adds. */
function ExampleList({ examples: { when, texts }, onUse }: { examples: Examples; onUse: (text: string) => void }): JSX.Element {
  const title = { now: t("hub.connectors.examples.title.connected"), afterConnecting: t("hub.connectors.examples.title.connect"), afterReconnecting: t("hub.connectors.examples.title.reconnect") }[when];
  return (
    <div class="hi-examples">
      <h4>{title}</h4>
      {texts.map((text) => {
        const words = <><Icon name="text.bubble" size={14} /><span>{`\u201c${text}\u201d`}</span></>;
        return when === "now" ? <button key={text} type="button" class="hi-example hb-focus" aria-label={t("hub.connectors.examples.accessibility", text)} aria-description={t("hub.connectors.examples.hint")} onClick={() => onUse(text)}>{words}<Icon name="arrow.up.right" size={12} /></button>
          : <div key={text} class="hi-example hi-example-later" role="note" aria-label={t("hub.connectors.examples.preview.accessibility", text)}>{words}</div>;
      })}
    </div>
  );
}

export interface ConnectorCardProps {
  id: ConnectorId;
  card: Card;
  onAction: (action: ConnectorAction) => void;
  onConfirmGmail: (isOn: boolean) => void;
  onExample: (text: string) => void;
}
export function ConnectorCard({ id, card, onAction, onConfirmGmail, onExample }: ConnectorCardProps): JSX.Element {
  const title = CONNECTOR_TITLE[id];
  return (
    <article class="hb-card hi-card" aria-label={title} data-connector={id}>
      <CardHeader mark={CONNECTOR_MARK[id]} title={title} label={card.label} meta={card.meta} />
      <p class="hi-card-summary">{connectorSummary(id)}</p>
      {card.note && <p class="hi-card-note">{card.note}</p>}
      {card.services.length > 0 && <div class="hi-pills">{card.services.map((service) => <HubBadgePill key={service} text={serviceTitle(service)} />)}</div>}
      {card.examples && <ExampleList examples={card.examples} onUse={onExample} />}
      {card.confirmsGmail !== undefined && <CardSwitch title={t("hub.connectors.google.confirmGmail.title")} detail={t("hub.connectors.google.confirmGmail.detail")} isOn={card.confirmsGmail} isEnabled={card.isUsable} onChange={onConfirmGmail} />}
      {card.line && <HubInlineStatus tone={card.line.tone} message={card.line.text} />}
      <CardButtons>
        {card.actions.map((action) => <HubButton key={action} title={actionTitle(action)} label={t("hub.connectors.action.accessibility", title, actionTitle(action))} role={actionRole(action)} isBusy={action === "connect" && card.isConnecting} isEnabled={action === "cancel" || card.isUsable} onPress={() => onAction(action)} />)}
      </CardButtons>
    </article>
  );
}

/** Where to add what is not here. The one add button is in the section below. */
export const UnlistedCard = (): JSX.Element => <div class="hi-unlisted"><IconTile icon="puzzlepiece.extension" size={18} tone="surface" /><div><h3>{t("hub.connectors.more.title")}</h3><p>{t("hub.connectors.more.detail")}</p></div></div>;
