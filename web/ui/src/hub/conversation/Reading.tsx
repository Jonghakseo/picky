/** An answer or a letter as reading text (`PickyReadingText`, style `hubReading`): the conversation room's renderer in the Hub's type. */
import type { JSX } from "preact";
import { Markdown } from "../../room/markdown/Markdown";
import { classes } from "../components/environment";

export const Reading = ({ text, onOpenLink, onOpenFile, class: className }: { text: string; onOpenLink: (url: string) => void; onOpenFile?: (path: string) => void; class?: string }): JSX.Element =>
  <div class="hb-selectable"><Markdown text={text} class={classes("hv-reading", className)} onOpenExternal={onOpenLink} {...(onOpenFile ? { onOpenFile } : {})} /></div>;
