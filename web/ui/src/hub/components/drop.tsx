/** A dashed place that takes one file (`PickyHubVaultImportDialog`, `PickyHubGmailSetupDialog`). */
import type { ComponentChildren, JSX } from "preact";
import { useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../icon/Icon";
import { classes } from "./environment";

export interface HubDropAreaProps {
  /** Read out for the whole place; without one its words do. */
  label?: string;
  /** `stack`: centered words over the buttons. `row`: what `children` draw, from left to right. */
  layout?: "stack" | "row";
  icon?: SymbolName;
  title?: string;
  detail?: string;
  class?: string;
  /** The file, not read. Undefined for anything else that is dropped, such as a link of a web page, which is never fetched. */
  onFile: (file: File | undefined) => void;
  children?: ComponentChildren;
}

export function HubDropArea({ label, layout = "stack", icon, title, detail, class: className, onFile, children }: HubDropAreaProps): JSX.Element {
  const [isOver, setOver] = useState(false);
  const over = (event: DragEvent): void => {
    event.preventDefault();
    setOver(true);
  };
  return (
    <div
      class={classes("hb-drop", `hb-drop-${layout}`, className)} data-over={isOver || undefined} {...(label ? { role: "group", "aria-label": label } : {})} onDragEnter={over} onDragOver={over}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        onFile(event.dataTransfer?.files[0]);
      }}
    >
      {icon && <Icon name={icon} size={26} class="hb-tone-tertiary" />}
      {title && <strong>{title}</strong>}
      {detail && <p>{detail}</p>}
      {layout === "row" ? children : children && <div>{children}</div>}
    </div>
  );
}
