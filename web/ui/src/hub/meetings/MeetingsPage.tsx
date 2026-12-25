/**
 * The Meetings page (`PickyHubMeetingsPage`): the list on the left, the selected meeting on the right, and the files and links that
 * bring new ones. The Host keeps the meetings; a button sends the same command as `picky meeting-*`.
 */
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubButton } from "../components/buttons";
import { useHub } from "../components/environment";
import { HubEmptyState, HubInlineStatus } from "../components/states";
import type { HubPageProps } from "../shell/registry";
import { MeetingsContext, SelectedContext } from "./context";
import { useFiles } from "./use-files";
import { useMeetingsPage } from "./use-meetings";
import { useSelectedMeeting } from "./use-selected";
import type { MeetingsActions, MeetingsData, MeetingSummary, PlaybackPort } from "./types";
import { Detail } from "./view/Detail";
import { List } from "./view/List";
import { useNow } from "./view/parts";
import { createVirtualFlow } from "./virtual-flow";

export interface MeetingsPageProps extends HubPageProps {
  data: MeetingsData;
  actions: MeetingsActions;
  playback: PlaybackPort;
}
export type PageState = ReturnType<typeof useMeetingsPage>;

/** A row's day and an ended meeting's section follow the clock. */
const LIST_TICK_MS = 60_000;

/** Quiet, because settings are not the page's job. The narrowest window shows the symbols alone. */
function SettingsLink({ icon, title, isCompact, onPress }: { icon: "wand.and.stars" | "gearshape"; title: string; isCompact: boolean; onPress: () => void }): JSX.Element {
  return <button type="button" class="hm-settings hb-focus" {...(isCompact ? { "aria-label": title, title } : {})} onClick={onPress}><Icon name={icon} size={11} />{!isCompact && <span>{title}</span>}</button>;
}

function Selected({ page, meeting }: { page: PageState; meeting: MeetingSummary }): JSX.Element {
  const selected = useSelectedMeeting(page, meeting);
  return <SelectedContext.Provider value={selected}><Detail /></SelectedContext.Provider>;
}

export function MeetingsPage({ isActive, navigator, data, actions, playback }: MeetingsPageProps): JSX.Element {
  const { contentWidth, modals } = useHub();
  const isCompact = contentWidth + 2 * hubTokens.layout.contentHorizontalPadding < hubTokens.meetingsContent.compactViewportWidth;
  const page = useMeetingsPage({ isActive, isCompact, navigator, modals, data, actions, playback });
  const { context, notice, setNotice, select } = page;
  const now = useNow(LIST_TICK_MS, isActive);

  // A dialog is made once, so it reads the data where it changes.
  const live = useMemo(() => signal(data), []);
  useLayoutEffect(() => { live.value = data; }, [data]);
  const begin = useRef<(id: string) => void>(undefined);
  begin.current = (id) => {
    context.search.setText("");
    select(id);
  };
  const flow = useMemo(() => createVirtualFlow({ modals, data: live, actions, onStarted: (id) => begin.current!(id), onNotice: (message) => setNotice({ tone: "error", message }) }), [modals, actions]);
  const files = useFiles(page, modals);
  const [isDropping, setDropping] = useState(false);
  const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes("Files") === true;

  const meetings = data.meetings ?? [];
  const isImporting = context.busy.has("importing");
  // In backticks: the import guard reads a string that ends in that word as an import.
  const importTitle = t(`hub.meetings.import`);
  return (
    <div
      class="hm-page" data-compact={isCompact || undefined}
      onDragOver={(event) => { if (!hasFiles(event)) return; event.preventDefault(); setDropping(true); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false); }}
      onDrop={(event) => { if (!hasFiles(event)) return; event.preventDefault(); setDropping(false); const paths = actions.droppedPaths([...event.dataTransfer!.files]); if (paths) files.take(paths); }}
    >
      <header class="hm-header">
        <div><h1>{t("hub.nav.meetings")}</h1><p>{t(isCompact ? "hub.meetings.subtitle.compact" : "hub.meetings.subtitle")}</p></div>
        <div>
          <SettingsLink icon="wand.and.stars" title={t("hub.meetings.helpers")} isCompact={isCompact} onPress={() => navigator.send({ type: "showSettings", leaf: "meetingHelpers" })} />
          <SettingsLink icon="gearshape" title={t("hub.meetings.settings")} isCompact={isCompact} onPress={() => navigator.send({ type: "showSettings", leaf: "meetingTranscriber" })} />
          {/* The empty state has the same button. */}
          {meetings.length > 0 && <HubButton title={importTitle} role="secondary" icon="square.and.arrow.down" isBusy={isImporting} onPress={files.choose} />}
          <HubButton title={t("hub.meetings.virtual.title")} icon="bubble.left.and.bubble.right" onPress={() => flow.open()} />
        </div>
      </header>
      {notice && <HubInlineStatus {...notice} action={{ title: t("common.close"), onPress: () => setNotice(undefined) }} />}
      {meetings.length === 0 ? <HubEmptyState icon="waveform" title={t("hub.meetings.empty.title")} message={t("hub.meetings.empty.message")} action={{ title: importTitle, icon: "square.and.arrow.down", isBusy: isImporting, onPress: files.choose }} /> : (
        <MeetingsContext.Provider value={context}>
          <div class="hb-card hm-browser">
            <List meetings={meetings} now={now} />
            {/* Another meeting starts with a transcript, tabs and editors of its own. */}
            {context.selected && <Selected key={context.selected.id} page={page} meeting={context.selected} />}
          </div>
        </MeetingsContext.Provider>
      )}
      {isDropping && <div class="hm-drop" aria-hidden="true"><span><Icon name="square.and.arrow.down" size={14} />{t("hub.meetings.drop")}</span></div>}
    </div>
  );
}
