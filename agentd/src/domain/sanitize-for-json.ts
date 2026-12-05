/**
 * Replaces lone UTF-16 surrogates so a payload always survives JSON.stringify and the
 * WebSocket frame. Pure string work: no transport or protocol knowledge.
 */
export function sanitizeForJson<T>(value: T): T {
  if (typeof value === "string") return repairLoneSurrogates(value) as T;
  if (Array.isArray(value)) return value.map((item) => sanitizeForJson(item)) as T;
  if (value && typeof value === "object") {
    const sanitized: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) sanitized[key] = sanitizeForJson(child);
    return sanitized as T;
  }
  return value;
}

/** The two ES2024 string methods, declared here because the compile target's library stops at ES2022. Node has both. */
type WellFormedString = string & { isWellFormed(): boolean; toWellFormed(): string };

/**
 * Each lone surrogate becomes U+FFFD and a valid pair stays, which is what `toWellFormed` does by definition. Nearly every string
 * is already well formed and is returned as it is: building a copy one character at a time took 21 ms for a 1.85 MB snapshot.
 */
function repairLoneSurrogates(value: string): string {
  const text = value as WellFormedString;
  return text.isWellFormed() ? value : text.toWellFormed();
}
