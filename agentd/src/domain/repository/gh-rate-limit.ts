/**
 * Whether what `gh` printed on a failed run says GitHub is limiting requests ("API rate limit exceeded", the secondary limit's
 * "abuse detection", an HTTP 429). `gh` outside `gh api -i` shows no headers, so the words are all there is to read.
 */
export function isGhRateLimitOutput(text: string): boolean {
  return /rate limit|abuse detection|secondary rate|HTTP 429/i.test(text);
}
