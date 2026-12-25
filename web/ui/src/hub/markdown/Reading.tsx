/** An answer or a letter as reading text, with the Hub's menu on it. */
import type { JSX } from "preact";
import { ReadingDocument, type ReadingDocumentProps } from "../../reading/ReadingDocument";
import type { TextMenuProps } from "../../reading/text-menu";
import { classes } from "../components/environment";
import { HubMenu } from "../components/menu";

const Menu = ({ at, ...menu }: TextMenuProps): JSX.Element => <HubMenu anchor={at} {...menu} />;

export const Reading = ({ class: className, ...document }: Omit<ReadingDocumentProps, "preset" | "menu"> & { class?: string }): JSX.Element =>
  <div class={classes("hb-reading hb-selectable", className)}><ReadingDocument preset="hubReading" menu={Menu} {...document} /></div>;
