/** The left side: the search field, the meetings in their sections, and the results in their place (`PickyHubMeetingsList`). */
import type { JSX } from "preact";
import { Icon, type SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { Spinner } from "../../components/buttons";
import { classes } from "../../components/environment";
import { HubFramedField } from "../../components/fields";
import { HubMenu, useContextMenu } from "../../components/menu";
import { HubSwitch } from "../../components/toggles";
import { useMeetings } from "../context";
import { clock } from "../model/format";
import { briefingLabel, hasUnreadNotes, hitGroups, rowMeta, rowTime, sections, showsAutoRecordMark, type Section } from "../model/list";
import type { MeetingSummary } from "../types";
import { Label, Marked } from "./parts";

/** A conversation's bubbles are full and red while it runs; a meeting that was only recorded has no symbol. */
function symbolOf({ status, source }: MeetingSummary): { icon: SymbolName; isLive?: boolean } | undefined {
  const isLive = status === "recording";
  if (source === "virtual") return { icon: isLive ? "bubble.left.and.bubble.right.fill" : "bubble.left.and.bubble.right", isLive };
  if (isLive) return { icon: "record.circle.fill", isLive };
  if (status === "paused") return { icon: "pause.circle.fill" };
  if (status === "planned") return { icon: "calendar" };
  return source === "imported" ? { icon: "square.and.arrow.down" } : undefined;
}

function Row({ meeting, now }: { meeting: MeetingSummary; now: number }): JSX.Element {
  const { selected, select, rename, briefingFor } = useMeetings();
  const menu = useContextMenu();
  const isSelected = selected?.id === meeting.id;
  const symbol = symbolOf(meeting);
  const briefing = briefingFor(meeting);
  const label = briefingLabel(briefing);
  const hasMark = showsAutoRecordMark(meeting);
  const isUnread = hasUnreadNotes(meeting);
  return (
    <div class="hm-row" onContextMenu={menu.open}>
      <button type="button" class="hm-row-button hb-focus" aria-current={isSelected ? "true" : undefined} onClick={() => select(meeting.id)}>
        <span class="hm-row-text">
          <span class="hm-row-title" data-status={meeting.status} data-strong={isSelected || isUnread || undefined}>
            {isUnread && <i class="hm-dot" role="img" aria-label={t("hub.meetings.row.unreadNotes")} />}
            {symbol && <Icon name={symbol.icon} size={10} class={symbol.isLive ? "hb-tone-danger" : "hb-tone-tertiary"} />}
            <span>{meeting.title}</span>
          </span>
          <span class={classes("hm-row-meta", meeting.status === "failed" && "hb-tone-warning", hasMark && !label && "hm-beside-mark")}>{rowMeta(meeting)}</span>
          {label && <span class={classes("hm-row-meta hm-row-briefing", briefing.kind === "arrived" && "hb-tone-action", hasMark && "hm-beside-mark")}><Icon name="doc.text" size={10} /><span>{label}</span></span>}
        </span>
        <span class="hm-row-time">{rowTime(meeting, now)}</span>
      </button>
      {hasMark && <span class="hm-row-mark" role="img" title={t("hub.meetings.autoRecord")} aria-label={t("hub.meetings.autoRecord")} onClick={() => select(meeting.id)}><Icon name="mic.fill" size={11} /></span>}
      {menu.at && <HubMenu anchor={menu.at} label={meeting.title} items={[{ title: t("hub.meetings.rename"), onSelect: () => rename(meeting.id) }]} onClose={menu.close} />}
    </div>
  );
}

function Heading({ section }: { section: Section }): JSX.Element {
  const { data: { settings }, actions } = useMeetings();
  return (
    <div class="hm-section" data-kind={section.kind}>
      <Label text={section.title} />
      {section.kind === "upcoming" && settings?.briefings && (
        <span class="hm-auto" title={t("hub.meetings.autoBriefing.help")}>{t("hub.meetings.autoBriefing")}<HubSwitch size="mini" label={t("hub.meetings.autoBriefing")} hint={t("hub.meetings.autoBriefing.help")} isOn={settings.briefingAuto} onChange={(briefingAuto) => actions.changeSettings({ briefingAuto })} /></span>
      )}
    </div>
  );
}

function Results(): JSX.Element {
  const { search: { phase, hits, text }, openHit } = useMeetings();
  if (phase === "loading") return <p class="hm-search-line" role="status"><Spinner size={12} />{t("hub.meetings.search.loading")}</p>;
  if (phase === "failed") return <p class="hm-search-line" role="alert">{t("hub.meetings.search.failed")}</p>;
  if (hits.length === 0) return <p class="hm-search-line" role="status">{t("hub.meetings.search.none", text.trim())}</p>;
  return (
    <>
      {hitGroups(hits).map((group) => (
        <section key={group.meetingId}>
          <div class="hm-section"><Label text={group.title} /></div>
          {group.hits.map((hit, index) => (
            <button key={index} type="button" class="hm-row-button hm-hit hb-focus" onClick={() => openHit(hit)}>
              <time>{clock(hit.segment.startMs)}</time><span><Marked text={hit.segment.text} query={text} /></span>
            </button>
          ))}
        </section>
      ))}
    </>
  );
}

export function List({ meetings, now }: { meetings: readonly MeetingSummary[]; now: number }): JSX.Element {
  const { search } = useMeetings();
  const isSearching = search.text.trim() !== "";
  return (
    <div class="hm-list">
      <HubFramedField label={t("hub.meetings.search.placeholder")} placeholder={t("hub.meetings.search.placeholder")} icon="magnifyingglass" iconSize={11} value={search.text} onInput={search.setText}>
        {isSearching && <button type="button" class="hm-clear" aria-label={t("hub.meetings.search.clear")} onClick={() => search.setText("")}><Icon name="xmark.circle.fill" size={11} /></button>}
      </HubFramedField>
      {/* A title being renamed keeps the focus while a row is pressed: choosing another meeting drops what was typed. */}
      <div class="hm-list-scroll" onMouseDown={(event) => { if (document.activeElement?.closest(".hm-title-field")) event.preventDefault(); }}>
        {isSearching ? <Results /> : sections(meetings, now).map((section) => (
          <section key={section.id}><Heading section={section} />{section.meetings.map((meeting) => <Row key={meeting.id} meeting={meeting} now={now} />)}</section>
        ))}
      </div>
    </div>
  );
}
