import { decodeInputText } from "../platform/input-text.js";

/** Long input for the `picky` CLI: standard input read to the end, and the one-source rule for a text argument. */

export async function readStdinText(stdin: AsyncIterable<unknown> = process.stdin): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  return decodeInputText(Buffer.concat(chunks));
}

export class CliTextInputError extends Error {}

/**
 * The text of `submit`, `pickle-followup`, and `pickle-steer`: the argument, or with `--stdin` standard input. Exactly one source,
 * and the text must not be empty. The text is sent as it was given; only the emptiness check ignores surrounding spaces.
 */
export async function textFromArgumentOrStdin(argument: string | undefined, useStdin: boolean | undefined, readStdin: () => Promise<string>): Promise<string> {
  if (useStdin && argument !== undefined) throw new CliTextInputError("Give the text either as an argument or with --stdin, not both");
  if (!useStdin && argument === undefined) throw new CliTextInputError("Give the text as an argument, or pass --stdin and send it on standard input");
  // A heredoc or `echo` ends in a line break that is not part of the message.
  const text = useStdin ? (await readStdin()).trimEnd() : argument!;
  if (!text.trim()) throw new CliTextInputError(useStdin ? "Standard input was empty" : "The text is empty");
  return text;
}
