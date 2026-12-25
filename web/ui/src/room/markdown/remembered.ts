/**
 * What `make` answered for the last `count` texts, together at most `characters` long: a bubble that comes back into view and a report that
 * opens again are not read a second time (`NSCache` in PickyReportMarkdownModel.swift). The answers are shared, so nobody may change one.
 */
export function remembered<Answer>(count: number, characters: number, make: (text: string) => Answer): (text: string) => Answer {
  const held = new Map<string, { answer: Answer }>();
  let length = 0;
  return (text) => {
    const known = held.get(text);
    // A map keeps the order of insertion: what was used last goes to its end.
    if (known) {
      held.delete(text);
      held.set(text, known);
      return known.answer;
    }
    const answer = make(text);
    if (text.length > characters) return answer;
    held.set(text, { answer });
    length += text.length;
    for (const oldest of held.keys()) {
      if (held.size <= count && length <= characters) break;
      held.delete(oldest);
      length -= oldest.length;
    }
    return answer;
  };
}
