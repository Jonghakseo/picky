/**
 * What the card draws its own way inside a message. Links are links to a reader and to a selection, wherever they lead. A block of code is
 * a plain box, cut after four lines in a message of the user and in a notice (`PickyCodeMarkdownBlockView`); card/bubbles.css decides where.
 */
import type { ComponentChildren, JSX } from "preact";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import { keptBlocks, keptLine } from "@ui/reading/kept-markdown";
import type { MarkdownParts } from "@ui/room/markdown/Markdown";
import { linkTarget } from "./link-target";

/** `PickyAgentResponsePreview.codeBlockMaxLines`. */
export const CODE_LINES = 4;

export interface LinkActions {
  openAddress(url: string): void;
  openFile(path: string): void;
  /** The words of a link that names no file here. */
  onUnresolved(path: string): void;
}

export function markdownParts(actions: LinkActions): MarkdownParts {
  return {
    blocks: keptBlocks,
    line: keptLine,
    link: (href, label, key) => {
      const target = linkTarget(href);
      if (!target) return <span key={key}>{label}</span>;
      if (target.kind === "address") return <Link key={key} onOpen={() => actions.openAddress(target.url)}>{label}</Link>;
      return <Link key={key} class="md-file-link" onOpen={() => (target.kind === "file" ? actions.openFile(target.path) : actions.onUnresolved(target.path))}>{label}</Link>;
    },
    code: (text, key) => <Code key={key} text={text} />,
  };
}

/** It has no `href`: a drag would take the address along instead of selecting the words, and nothing may lead the page itself elsewhere. */
function Link({ class: className, onOpen, children }: { class?: string; onOpen: () => void; children: ComponentChildren }): JSX.Element {
  return (
    <a
      role="link" tabIndex={0} class={className}
      // A press that moves the keyboard here would end the selection it starts.
      onPointerDown={({ currentTarget }) => { currentTarget.removeAttribute("tabindex"); setTimeout(() => { currentTarget.tabIndex = 0; }); }}
      onClick={(event) => {
        // The end of a drag that selected its words is no click.
        if (event.detail === 0 || getSelection()?.isCollapsed !== false) onOpen();
      }}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); onOpen(); } }}
    >{children}</a>
  );
}

function Code({ text }: { text: string }): JSX.Element {
  const lines = text.split("\n");
  const rest = lines.slice(CODE_LINES);
  return (
    <div class="md-code">
      <pre tabIndex={0}><code>{lines.slice(0, CODE_LINES).join("\n") || " "}{rest.length > 0 ? <span class="cb-rest">{`\n${rest.join("\n")}`}</span> : null}</code></pre>
      {rest.length > 0 ? <div class="cb-more"><Icon name="ellipsis" size={8} />{t("hud.markdown.omittedLines", rest.length)}</div> : null}
    </div>
  );
}
