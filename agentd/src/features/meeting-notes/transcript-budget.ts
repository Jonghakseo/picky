/**
 * Long transcripts are cut to a token budget before they reach the model: the start and the end stay whole (agenda and
 * wrap-up carry most decisions), and the middle is sampled line by line at an even stride.
 */

/** Korean and other CJK text costs about one token per character, so the estimate is deliberately pessimistic. */
const CHARS_PER_TOKEN = 2;
/** What one summarizing call may spend on the transcript. */
export const DEFAULT_TRANSCRIPT_TOKEN_BUDGET = 60_000;
/** One endless line (a transcriber that never found a pause) must not eat the budget. */
const MAX_LINE_CHARS = 2_000;
/** Shares of the budget that go to the start and to the end; the middle gets what is left. */
const EDGE_SHARE = 0.3;

export interface BudgetedTranscript {
  text: string;
  /** True when lines were left out. */
  cut: boolean;
  totalLines: number;
  keptLines: number;
}

export function budgetTranscript(transcript: string, tokenBudget = DEFAULT_TRANSCRIPT_TOKEN_BUDGET): BudgetedTranscript {
  const lines = transcript.split("\n").map((line) => (line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line));
  const budget = Math.max(1, Math.floor(tokenBudget * CHARS_PER_TOKEN));
  const cost = (index: number): number => (lines[index] as string).length + 1;
  let total = 0;
  for (let index = 0; index < lines.length; index += 1) total += cost(index);
  if (total <= budget) return { text: lines.join("\n"), cut: false, totalLines: lines.length, keptLines: lines.length };

  const edge = Math.floor(budget * EDGE_SHARE);
  let headEnd = 0;
  let headChars = 0;
  while (headEnd < lines.length && headChars + cost(headEnd) <= edge) headChars += cost(headEnd++);
  let tailStart = lines.length;
  let tailChars = 0;
  while (tailStart > headEnd && tailChars + cost(tailStart - 1) <= edge) tailChars += cost(--tailStart);

  const middleBudget = budget - headChars - tailChars;
  let middleChars = 0;
  for (let index = headEnd; index < tailStart; index += 1) middleChars += cost(index);
  const stride = Math.max(1, Math.ceil(middleChars / Math.max(1, middleBudget)));
  const picked = new Set<number>();
  let used = 0;
  for (let index = headEnd + Math.floor(stride / 2); index < tailStart; index += stride) {
    if (used + cost(index) > middleBudget) continue;
    used += cost(index);
    picked.add(index);
  }

  const out = lines.slice(0, headEnd);
  let gap = 0;
  for (let index = headEnd; index < tailStart; index += 1) {
    if (!picked.has(index)) {
      gap += 1;
      continue;
    }
    if (gap > 0) out.push(omitted(gap));
    gap = 0;
    out.push(lines[index] as string);
  }
  if (gap > 0) out.push(omitted(gap));
  out.push(...lines.slice(tailStart));
  return { text: out.join("\n"), cut: true, totalLines: lines.length, keptLines: headEnd + picked.size + (lines.length - tailStart) };
}

function omitted(count: number): string {
  return `[... ${count} line${count === 1 ? "" : "s"} omitted ...]`;
}
