/** The HUD page: for now it says whether client-core and the Host answer. */
import { render } from "preact";
import type { JSX } from "preact";
import "@ui/styles/tokens.css";
import "@ui/styles/base.css";
import { resolveLocale, setLocale, t } from "@ui/i18n";
import { startHover } from "./page/hover";
import { BrowserShell } from "./page/shell";
import { socketSource, topicSignal } from "./page/source";

setLocale(resolveLocale(navigator.language));
startHover(new BrowserShell(window), document);
const source = socketSource(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/pages`);
const dock = topicSignal(source, "dock").value;

function Page(): JSX.Element {
  if (!source.linked.value) return <p>{t("desktop.connection.connecting")}</p>;
  return <ul>{Object.values(dock.value?.rows ?? {}).map((row) => <li key={row.id}>{row.title}</li>)}</ul>;
}

const root = document.getElementById("hud");
if (root) render(<Page />, root);
