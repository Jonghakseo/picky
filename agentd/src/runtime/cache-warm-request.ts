/** Pi's cache warmer asks for one token with retries off; turn and summary requests never do both. */
export function isCacheWarmRequest(options: { maxTokens?: number; maxRetries?: number } | undefined): boolean {
  return options?.maxTokens === 1 && options.maxRetries === 0;
}
