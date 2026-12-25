/** Keys, tokens, and the user's name in home paths, taken out of what leaves Picky or is shown (`PickyDiagnosticTextRedactor`). */
const SECRETS: readonly (readonly [RegExp, string])[] = [
  [/(?:\\?")(api[_-]?key|apikey|token|target_token|notifytoken|secret|password|authorization)(?:\\?")\s*:\s*(?:\\?")(?:\\.|[^"\\])*(?:\\?")/gi, "<redacted>"],
  [/\b(api[_-]?key|apikey|token|target_token|notifytoken|secret|password|authorization)\s*[:=]\s*"?[^\s,"'}]+"?/gi, "<redacted>"],
  [/Authorization:\s*Bearer\s+[^\s,"'}]+/gi, "<redacted>"],
  [/xoxb-[A-Za-z0-9-]+/g, "<redacted>"],
  [/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g, "<redacted>"],
  [/sk-[A-Za-z0-9_-]{20,}/g, "<redacted>"],
  [/\b(?:bot)?\d{6,20}:[A-Za-z0-9_-]{30,}/g, "<redacted>"],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "<redacted>"],
  [/\/Users\/[^/\s"',}]+/g, "/Users/<redacted-user>"],
  // The same on Windows, where a user's name may have spaces and a log line doubles the backslashes.
  [/([A-Z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/))(?:[^\\/:"'\r\n]+(?=[\\/])|[^\\/\s"',}]+)/gi, "$1<redacted-user>"],
  [/\/private\/var\/folders\/[^/\s"',}]+\/[^/\s"',}]+\/[^/\s"',}]+/g, "/private/var/folders/<redacted>/<redacted>/<redacted>"],
];

export function redacted(text: string): string {
  return SECRETS.reduce((rest, [pattern, replacement]) => rest.replace(pattern, replacement), text);
}
