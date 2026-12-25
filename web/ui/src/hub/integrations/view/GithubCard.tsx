/** The GitHub card (`PickyHubGithubCard`). The Host runs `gh`; nobody signs out here, because Pickles use the same login. */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubBadgePill, HubInlineStatus } from "../../components/states";
import { githubActionIcon, githubActionTitle, githubCard, isCancel, remainingText, type GithubAction, type GithubCard as Card } from "../model/github-card";
import type { GithubModel } from "../model/github-store";
import { oneLine, type ResponseStyle } from "../model/github-styles";
import { CardButtons, CardHeader, CardSwitch } from "./ConnectorCards";

const TITLE = "GitHub";

/** One tick a second, only while the panel is there. */
function CodePanel({ panel: { purpose, code, expiresAt } }: { panel: NonNullable<Card["panel"]> }): JSX.Element {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const left = remainingText(expiresAt, now);
  return (
    <div class="hi-code">
      <span>{t("hub.github.code.title")}</span>
      {code === undefined ? <em>{t("hub.github.code.waiting")}</em> : <strong class="hb-selectable">{code}</strong>}
      <small>{purpose === "scopes" ? t("hub.github.code.remaining.scopes", left) : t("hub.github.code.remaining.login", left)}</small>
    </div>
  );
}

function Styles({ styles, onEdit }: { styles: readonly ResponseStyle[]; onEdit: (style?: string) => void }): JSX.Element {
  return (
    <section class="hi-styles">
      <h4>{t("hub.github.styles.title")}</h4>
      <p>{t("hub.github.styles.detail")}</p>
      {styles.map(({ id, name, instruction, isDefault }) => (
        <button key={id} type="button" class="hi-style hb-focus" title={t("hub.github.styles.row.accessibility", name)} aria-label={[t("hub.github.styles.row.accessibility", name), isDefault && t("hub.github.styles.default")].filter(Boolean).join(", ")} onClick={() => onEdit(id)}>
          <span><span class="hi-style-name"><b class="hb-cut">{name}</b>{isDefault && <HubBadgePill text={t("hub.github.styles.default")} />}</span><small class="hb-cut">{oneLine(instruction)}</small></span><Icon name="pencil" size={14} />
        </button>
      ))}
      <div><HubButton title={t("hub.github.styles.add")} icon="plus" role="secondary" onPress={() => onEdit()} /></div>
    </section>
  );
}

export function GithubCard({ model, isActive, onEditStyle }: { model: GithubModel; isActive: boolean; onEditStyle: (style?: string) => void }): JSX.Element {
  const { update, watching, refusal, styles, editor } = model.state.value;
  const card = githubCard(update, { watching, refusal, now: Date.now() });
  useEffect(() => {
    if (!isActive) return;
    model.refresh();
    // They may have signed in or out in a terminal meanwhile.
    const look = (): void => model.refresh();
    addEventListener("focus", look);
    return () => removeEventListener("focus", look);
  }, [isActive]);
  // The pull request popover asks for an editor and opens this page. The editor starts with what the style has, so it waits for the styles.
  useEffect(() => {
    if (!isActive || !editor || (editor.style !== undefined && styles.length === 0)) return;
    const { style } = model.takeEditorRequest()!;
    if (style === undefined || styles.some(({ id }) => id === style)) onEditStyle(style);
  }, [isActive, editor, styles]);
  // The line about the request limit ends with its time, also when nothing arrives.
  const [, redraw] = useState(0);
  const until = update?.throttledUntil === undefined ? undefined : Date.parse(update.throttledUntil) - Date.now();
  useEffect(() => {
    if (until === undefined || until <= 0) return;
    const timer = setTimeout(() => redraw((count) => count + 1), until);
    return () => clearTimeout(timer);
  }, [update?.throttledUntil]);

  const run = (action: GithubAction): void => {
    switch (action) {
      case "prepare": case "retryInstall": return model.run("install");
      case "recheck": return model.refresh(true);
      case "copyCodeAndOpen": return model.copyCodeAndOpen();
      default: return model.run(action);
    }
  };
  return (
    <article class="hb-card hi-card" aria-label={TITLE} data-connector="github">
      <CardHeader mark="github-logo" title={TITLE} label={card.label} meta={t("hub.github.meta")} />
      <p class="hi-card-summary">{t("hub.github.summary")}</p>
      {card.install && <div class="hi-install"><progress aria-label={card.install.text} {...(card.install.fraction === undefined ? {} : { value: card.install.fraction, max: 1 })} /><span role="status">{card.install.text}</span></div>}
      {card.panel && <CodePanel panel={card.panel} />}
      {card.line && <HubInlineStatus tone={card.line.tone} message={card.line.text} />}
      {card.watching !== undefined && <CardSwitch title={t("hub.github.watch.title")} detail={t("hub.github.watch.detail")} isOn={card.watching} onChange={model.setWatching} />}
      {card.watching && styles.length > 0 && <Styles styles={styles} onEdit={onEditStyle} />}
      {card.buttons.length > 0 && <CardButtons>{card.buttons.map(({ action, isBusy = false, isEnabled = true }) => <HubButton key={action} title={githubActionTitle(action)} label={t("hub.connectors.action.accessibility", TITLE, githubActionTitle(action))} icon={githubActionIcon(action)} role={isCancel(action) ? "secondary" : "primary"} isBusy={isBusy} isEnabled={isEnabled} onPress={() => run(action)} />)}</CardButtons>}
      {card.tool && <p class="hi-tool">{card.tool}</p>}
    </article>
  );
}
