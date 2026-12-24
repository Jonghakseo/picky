/** Hub > Vault (`PickyHubVaultPage`): the logins and tokens agents may use, and the two choices that matter most on each row. */
import type { JSX } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubButton, HubGlyphButton, Spinner, type HubButtonProps } from "../components/buttons";
import { useHub } from "../components/environment";
import { HubTextField } from "../components/fields";
import { HubColumn, HubInlineStatus, HubPageHeader } from "../components/states";
import { DIALOG_WIDTH } from "../constants";
import type { HubPageProps } from "../shell/registry";
import { VirtualRows } from "../statistics/VirtualRows";
import { AddDialog } from "./AddDialog";
import { bulkNote, bulkTarget, removalNote } from "./bulk";
import { BulkDialog, RemoveGroupDialog } from "./BulkDialog";
import { createVaultChanges } from "./changes";
import { DetailDialog } from "./DetailDialog";
import { ImportDialog } from "./ImportDialog";
import { matching, missingNote, sections, sourceKey, sourceTitle, tabTitle, VAULT_TABS, type SourceGroup, type VaultTab } from "./list";
import { VaultSegments } from "./parts";
import { GroupRow, ItemRow } from "./Rows";
import type { FailureCode, ImportOutcome, VaultActions, VaultData, VaultItem, VaultSource } from "./types";
import { failureText, importedTitle } from "./words";

export interface VaultPageProps extends HubPageProps {
  data: VaultData;
  /** Read by the dialogs, which outlive the drawing that opened them. It reads signals. */
  current: () => VaultData;
  actions: VaultActions;
  now?: () => number;
}

/** `present(width:)` in PickyHubVaultPage. */
const [WIDE, BULK] = [560, 460];
const SEARCH_WIDTH = 200;
/** In backquotes: the architecture guard reads `import` before a plain quote as an import statement. */
const importLabel = (): string => t(`vault.import`);

function EmptyCard({ icon, title, detail, button }: { icon: SymbolName; title: string; detail: string; button: Pick<HubButtonProps, "title" | "role" | "onPress"> }): JSX.Element {
  return <div class="hb-card vt-empty"><Icon name={icon} size={22} class="hb-tone-action" /><strong>{title}</strong><p>{detail}</p><HubButton {...button} /></div>;
}

function ImportNote({ outcome, source, onClose }: { outcome: ImportOutcome; source: VaultSource; onClose: () => void }): JSX.Element {
  return (
    <div class="vt-imported" role="status">
      <Icon name="checkmark.circle.fill" size={16} class="hb-tone-success" />
      <div><strong>{importedTitle(outcome)}</strong>{outcome.created > 0 && <p>{t("vault.import.done.grouped", sourceTitle(source))}</p>}</div>
      <HubGlyphButton icon="xmark" label={t("common.dismiss")} onPress={onClose} />
    </div>
  );
}

/**
 * One line when all of it fits. Else the search goes under the tabs and the buttons, and then the buttons under the tabs, so no
 * title is squeezed until it breaks.
 */
function Toolbar({ tabs, search, buttons }: { tabs: JSX.Element; search: JSX.Element; buttons: JSX.Element }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const { fontScale, contentWidth } = useHub();
  const [isOneLine, setOneLine] = useState(false);
  useLayoutEffect(() => {
    const [first, , last] = box.current!.children as unknown as HTMLElement[];
    setOneLine(first!.offsetWidth + SEARCH_WIDTH * fontScale + last!.offsetWidth + 24 <= contentWidth);
  });
  return <div ref={box} class="vt-toolbar" data-one-line={isOneLine || undefined}>{tabs}<div class="vt-search">{search}</div><div class="vt-toolbar-buttons">{buttons}</div></div>;
}

type Entry = { key: string } & ({ item: VaultItem; isInGroup: boolean } | { group: SourceGroup });

export function VaultPage({ data, current, actions, now = Date.now }: VaultPageProps): JSX.Element {
  const { modals } = useHub();
  const [tab, setTab] = useState<VaultTab>("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
  const [imported, setImported] = useState<{ outcome: ImportOutcome; source: VaultSource }>();
  const [failure, setFailure] = useState<string>();
  const latest = useRef(actions);
  latest.current = actions;
  const changes = useMemo(() => createVaultChanges((id, patch) => latest.current.update(id, patch)), []);
  const items = changes.shown(data.items ?? []);
  const close = (): void => modals.dismiss();
  const present = (label: string, width: number, content: () => JSX.Element, more: Partial<Parameters<typeof modals.present>[0]> = {}): number => {
    setFailure(undefined);
    return modals.present({ label, width, content, ...more });
  };

  const add = (): void => void present(t("vault.add.title"), WIDE, () => <AddDialog actions={actions} onClose={close} />);
  const openItem = ({ id, name }: VaultItem): void => void present(name, WIDE, () => <DetailDialog id={id} current={current} actions={actions} changes={changes} now={now} onClose={close} />);
  const importLogins = (): void => {
    const onImported = (outcome: ImportOutcome, source: VaultSource): void => {
      if (outcome.created + outcome.updated === 0) return;
      setImported({ outcome, source });
      setQuery("");
      // What came in is off, which the "On" tab does not show.
      if (outcome.created > 0) setTab((shown) => (shown === "enabled" ? "all" : shown));
    };
    present(t("vault.import.title"), WIDE, () => <ImportDialog current={() => current().importing} actions={actions.imports} onImported={onImported} onClose={close} />, { onWillDismiss: actions.imports.close });
  };
  const bulkEdit = (): void => {
    const target = bulkTarget(items, tab, query, open);
    let isRunning = false;
    const id = present(t("vault.bulk"), BULK, () => (
      <BulkDialog target={target} actions={actions} onRunning={(runs) => { isRunning = runs; }} onCancel={close} onFinished={(outcome) => {
        setFailure(bulkNote(outcome));
        modals.dismiss(id);
      }} />
    ), { canDismiss: () => !isRunning });
  };
  const removeGroup = (source: VaultSource): void => {
    const key = sourceKey(source);
    const mark = (isRemoving: boolean): void => setRemoving((keys) => new Set(isRemoving ? [...keys, key] : [...keys].filter((other) => other !== key)));
    const id = present(sourceTitle(source), DIALOG_WIDTH.confirm, () => (
      <RemoveGroupDialog
        source={source} items={() => changes.shown(current().items ?? []).filter((item) => !item.enabled && item.source && sourceKey(item.source) === key)} onCancel={close}
        onConfirm={() => {
          mark(true);
          void actions.removeDisabled(source).then((outcome) => {
            mark(false);
            setFailure(removalNote(outcome));
            modals.dismiss(id);
          });
        }}
      />
    ));
  };
  const change = (id: string, patch: Parameters<typeof changes.change>[1]): void => {
    setFailure(undefined);
    void changes.change(id, patch).then((code: FailureCode | undefined) => { if (code) setFailure(failureText(code)); });
  };
  const toggle = (key: string): void => setOpen(new Set(open.has(key) ? [...open].filter((other) => other !== key) : [...open, key]));

  const { rows, groups } = useMemo(() => sections(items, tab, query), [items, tab, query]);
  const row = (item: VaultItem, isInGroup: boolean): Entry => ({ key: item.id, item, isInGroup });
  const entries: Entry[] = [...rows.map((item) => row(item, false)), ...groups.flatMap((group): Entry[] => [{ key: `group|${group.key}`, group }, ...(open.has(group.key) ? group.items.map((item) => row(item, true)) : [])])];

  const list = (): JSX.Element => (
    <>
      <Toolbar
        tabs={<VaultSegments label={t("vault.tabs.label")} options={VAULT_TABS.map((value) => ({ value, title: tabTitle(value, items) }))} value={tab} onChange={setTab} />}
        search={<><Icon name="magnifyingglass" size={13} /><HubTextField label={t("vault.search.label")} placeholder={t("vault.search.placeholder")} value={query} onInput={setQuery} /></>}
        buttons={<>
          {/* It waits for a removal, which takes what the list shows as off. */}
          <HubButton title={t("vault.bulk")} role="secondary" icon="slider.horizontal.3" isEnabled={removing.size === 0 && matching(items, tab, query).length > 0} onPress={bulkEdit} />
          <HubButton title={importLabel()} role="secondary" icon="square.and.arrow.down" onPress={importLogins} />
          <HubButton title={t("vault.add")} icon="plus" onPress={add} />
        </>}
      />
      {entries.length === 0 ? <div class="hb-card vt-none">{query.trim() === "" ? t("vault.list.empty.tab") : t("vault.list.empty.search")}</div> : (
        <div class="hb-card vt-list">
          <VirtualRows keys={entries.map(({ key }) => key)} estimate={60} scroller=".hb-page">
            {(index) => {
              const entry = entries[index]!;
              if ("group" in entry) return <GroupRow group={entry.group} isOpen={open.has(entry.group.key)} isRemoving={removing.has(entry.group.key)} onToggle={() => toggle(entry.group.key)} onImportAgain={importLogins} onRemove={() => removeGroup(entry.group.source)} />;
              return <ItemRow item={entry.item} isInGroup={entry.isInGroup} missing={missingNote(entry.item.id, data)} now={now()} onOpen={() => openItem(entry.item)} onChange={(patch) => change(entry.item.id, patch)} />;
            }}
          </VirtualRows>
        </div>
      )}
      <p class="vt-hint vt-footnote">{t("vault.footnote")}</p>
    </>
  );
  const empty = (): JSX.Element => (
    <div class="vt-nothing">
      <h2>{t("vault.empty.title")}</h2>
      <div>
        <EmptyCard icon="plus.circle" title={t("vault.empty.add.title")} detail={t("vault.empty.add.detail")} button={{ title: t("vault.add"), onPress: add }} />
        <EmptyCard icon="square.and.arrow.down" title={t("vault.empty.import.title")} detail={t("vault.empty.import.detail")} button={{ title: importLabel(), role: "secondary", onPress: importLogins }} />
      </div>
      <p class="vt-hint">{t("vault.footnote")}</p>
    </div>
  );
  return (
    <HubColumn>
      <HubPageHeader title={t("hub.nav.vault")} subtitle={t("hub.page.vault.subtitle")} />
      {failure && <div class="vt-failure"><HubInlineStatus tone="error" message={failure} /></div>}
      {imported && <ImportNote {...imported} onClose={() => setImported(undefined)} />}
      {!data.items ? (data.isConnected ? <div class="vt-waiting" role="status"><Spinner />{t("vault.state.loading")}</div> : <HubInlineStatus tone="warning" message={t("vault.state.disconnected")} />) : items.length === 0 ? empty() : list()}
    </HubColumn>
  );
}
