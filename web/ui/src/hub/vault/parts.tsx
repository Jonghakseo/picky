/** The small pieces of the Vault page and its dialogs (`PickyHubVaultComponents.swift`). */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubGlyphButton } from "../components/buttons";
import { classes } from "../components/environment";
import { HubTextArea, HubTextField } from "../components/fields";
import { HubMenuPicker, type HubMenuPickerProps } from "../components/menus";
import { HubSegments, type Choice } from "../components/toggles";

/** Segments at their own width in a taller track than the shared ones (26 points in 3). */
export const VaultSegments = <Value extends string>(props: { label: string; options: readonly Choice<Value>[]; value: Value; onChange: (value: Value) => void }): JSX.Element => <div class="vt-segments"><HubSegments {...props} /></div>;
/** A menu as wide as its value. */
export const VaultMenu = <Value extends string | number | undefined>(props: Omit<HubMenuPickerProps<Value>, "width">): JSX.Element => <span class="vt-menu"><HubMenuPicker {...props} /></span>;

export const VaultField = ({ title, hint, children }: { title: string; hint?: string | undefined; children: ComponentChildren }): JSX.Element => <div class="vt-field"><span class="vt-label">{title}</span>{children}{hint && <p class="vt-hint">{hint}</p>}</div>;

/** Several lines, 56 to 96 points high, then it scrolls. */
export function VaultLines({ isCode = true, isFocused = false, ...field }: { label: string; value: string; placeholder: string; isInvalid?: boolean; isCode?: boolean; /** Takes the cursor when it appears. */ isFocused?: boolean; onInput: (value: string) => void }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (isFocused) box.current!.querySelector("textarea")!.focus(); }, []);
  return <div ref={box}><HubTextArea {...field} lines={[3.5, 6]} textClass={isCode ? "vt-code" : ""} /></div>;
}

/** Hidden while it is typed, with an eye for a look at what was pasted. */
export function VaultSecret({ label, value, placeholder, onInput }: { label: string; value: string; placeholder: string; onInput: (value: string) => void }): JSX.Element {
  const [isShown, setShown] = useState(false);
  return (
    <div class="vt-secret">
      <HubTextField label={label} value={value} placeholder={placeholder} isMonospaced isSecret={!isShown} onInput={onInput} />
      <HubGlyphButton icon={isShown ? "eye.slash" : "eye"} label={isShown ? t("vault.field.token.hide") : t("vault.field.token.show")} onPress={() => setShown(!isShown)} />
    </div>
  );
}

export const SummaryBox = ({ children }: { children: ComponentChildren }): JSX.Element => <div class="hb-card vt-summary">{children}</div>;
export const SummaryRow = ({ label, value, isCode = true, tone, children }: { label: string; value: string; isCode?: boolean; tone?: "tertiary" | "warning"; children?: ComponentChildren }): JSX.Element => (
  <div class="vt-summary-row"><span>{label}</span><span class={classes("hb-selectable", isCode && "vt-code", tone && `hb-tone-${tone}`)}>{value}</span>{children && <div>{children}</div>}</div>
);

export const Badge = ({ text, tone, label }: { text: string; tone?: "success" | "neutral" | "warning"; label?: string }): JSX.Element => <span class="vt-badge" data-tone={tone} {...(label ? { role: "img", "aria-label": label } : {})}>{text}</span>;

/** A dashed zone that takes one file. Its content is not read here. */
export function DropZone({ icon, title, detail, onDrop, children }: { icon: SymbolName; title: string; detail: string; onDrop: (file: File | undefined) => void; children: ComponentChildren }): JSX.Element {
  const [isOver, setOver] = useState(false);
  const over = (event: DragEvent): void => {
    event.preventDefault();
    setOver(true);
  };
  return (
    <div
      class="vt-drop" data-over={isOver || undefined} onDragEnter={over} onDragOver={over}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        onDrop(event.dataTransfer?.files[0]);
      }}
    >
      <Icon name={icon} size={26} />
      <strong>{title}</strong>
      <p>{detail}</p>
      <div>{children}</div>
    </div>
  );
}
