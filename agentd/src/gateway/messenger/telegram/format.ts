/**
 * Model replies are Markdown; Telegram renders a small HTML subset
 * (https://core.telegram.org/bots/api#html-style). Everything is escaped
 * first, then only fenced code, inline code, bold, and http(s) links become
 * tags, so an unmatched marker stays plain text instead of breaking the parse.
 * If Telegram still refuses the result, the adapter sends the piece as plain
 * text (docs/remote-messenger-plan.md, "답 보내기").
 */
export function escapeTelegramHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function markdownToTelegramHtml(markdown: string): string {
  const out: string[] = [];
  const fence = /^```([^\n`]*)\n([\s\S]*?)^```[ \t]*$/gm;
  let last = 0;
  for (const match of markdown.matchAll(fence)) {
    const index = match.index ?? 0;
    out.push(inline(markdown.slice(last, index)));
    const language = match[1].trim();
    const code = escapeTelegramHtml(match[2].replace(/\n$/, ""));
    out.push(language && /^[A-Za-z0-9_+-]{1,30}$/.test(language) ? `<pre><code class="language-${language}">${code}</code></pre>` : `<pre>${code}</pre>`);
    last = index + match[0].length;
  }
  out.push(inline(markdown.slice(last)));
  return out.join("");
}

function inline(text: string): string {
  // Inline code first, so markers inside it are left alone.
  const parts = text.split(/(`[^`\n]+`)/g);
  return parts.map((part) => {
    if (/^`[^`\n]+`$/.test(part)) return `<code>${escapeTelegramHtml(part.slice(1, -1))}</code>`;
    let escaped = escapeTelegramHtml(part);
    escaped = escaped.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_whole, label: string, url: string) => `<a href="${url.replace(/"/g, "&quot;")}">${label}</a>`);
    escaped = escaped.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
    escaped = escaped.replace(/^#{1,6}\s+(.+)$/gm, "<b>$1</b>");
    return escaped;
  }).join("");
}
