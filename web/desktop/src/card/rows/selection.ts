/**
 * A drag selects within the piece of a message it began in. On the Mac each run of headings, paragraphs and bullets is a text view, and so
 * is each block of code and each cell of a table; here they are one page, so everything else is closed to the selection from the press on.
 */
const BOX = ".md-code, .md-mermaid, .md-table";
const PIECE = ".md-code pre, .md-mermaid-scroll, .md-table :is(th, td), .md-card-title, .md-card-label, .md-card-value, .xmsg-body";
const MARK = "data-selecting";

export function startSelection(event: PointerEvent): void {
  // The menu of the right button is about what is selected.
  if (event.button !== 0) return;
  const target = event.target as Element;
  const conversation = target.closest(".msgs");
  if (!conversation) return;
  for (const marked of [conversation, ...conversation.querySelectorAll(`[${MARK}]`)]) marked.removeAttribute(MARK);
  const pieces = piecesAt(target, event.clientY);
  if (pieces.length === 0) return;
  conversation.setAttribute(MARK, "");
  for (const piece of pieces) piece.setAttribute(MARK, "");
}

function piecesAt(target: Element, y: number): Element[] {
  const piece = target.closest(PIECE);
  if (piece) return [piece];
  const blocks = [...(target.closest(".md--mac, .md--inline")?.children ?? [])];
  // Between two blocks the text itself was pressed.
  const at = blocks.findIndex((block) => block.contains(target) || (block.parentElement === target && block.getBoundingClientRect().bottom >= y));
  if (at < 0 || blocks[at]!.matches(BOX)) return [];
  let [start, end] = [at, at + 1];
  while (start > 0 && !blocks[start - 1]!.matches(BOX)) start -= 1;
  while (end < blocks.length && !blocks[end]!.matches(BOX)) end += 1;
  return blocks.slice(start, end);
}
