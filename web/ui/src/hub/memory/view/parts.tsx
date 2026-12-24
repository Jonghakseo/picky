/** Pieces of the memory list and its dialogs. */
import type { JSX } from "preact";
import { t } from "../../../i18n";
import { useEffect, useRef } from "preact/hooks";
import { HubTextArea } from "../../components/fields";
import { isRuleTooLong } from "../model/cleanup";
import { memoryTierTitle, type MemoryTier } from "../model/presentation";

export const TierBadge = ({ tier }: { tier: MemoryTier }): JSX.Element => <span class={`hmem-badge ${tier === "profile" ? "hmem-badge-core" : ""}`}>{memoryTierTitle(tier)}</span>;

/** One to six lines. Return is the dialog's main button; Alt or Shift with Return starts a line. */
export function RuleField({ value, placeholder, takesFocus = false, onInput, onSubmit }: { value: string; placeholder: string; takesFocus?: boolean; onInput: (text: string) => void; onSubmit: () => void }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (takesFocus) box.current!.querySelector("textarea")!.focus(); }, []);
  return <div ref={box} class="hmem-rule-field"><HubTextArea label={placeholder} placeholder={placeholder} lines={[1, 6]} value={value} isInvalid={isRuleTooLong(value)} onInput={onInput} onSubmit={onSubmit} /></div>;
}
export const TooLong = (): JSX.Element => <p class="hp-small hb-tone-danger" role="alert">{t("hub.memory.dreaming.rules.tooLong")}</p>;
