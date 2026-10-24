// Joins the `repositoryResult` parts of one repository answer back into the document text
// (agentd/src/host/repository-protocol.ts: the parts' bodies in `part` order are the document, the final part carries the
// fingerprint). Pure on purpose, with no I/O and no Node imports: the gateway uses it today and the web desktop client of step 4
// can use it when it talks to the Host directly.
//
// One assembler holds one answer, for one command id; the caller matches `commandId` before it feeds a part. The Host sends parts
// from 0, in order, each asked for after the client took the one before, so anything else is a broken answer and is refused here
// rather than guessed at.

/** The fields of a `repositoryResult` event the assembler reads. */
export interface RepositoryAnswerPart {
  part: number;
  final: boolean;
  body: string;
  fingerprint?: string;
}

export interface RepositoryAnswer {
  /** The document's JSON text: the bodies joined in part order. */
  text: string;
  /** The Host's sha256 (hex) of `text`; empty-bodied for a `fingerprintOnly` answer. */
  fingerprint: string;
}

export class RepositoryAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepositoryAnswerError";
  }
}

export class RepositoryAnswerAssembler {
  private readonly bodies: string[] = [];
  private finished = false;

  /**
   * Takes the next part. Returns the whole answer on the final part and `undefined` before it. Throws
   * `RepositoryAnswerError` for a part that is not the next one (out of order, a duplicate, or a gap), for a part after the final
   * one, and for a final part without a fingerprint.
   */
  accept(part: RepositoryAnswerPart): RepositoryAnswer | undefined {
    if (this.finished) throw new RepositoryAnswerError("a part arrived after the final part");
    if (part.part !== this.bodies.length) {
      throw new RepositoryAnswerError(`expected part ${this.bodies.length} but got part ${part.part}`);
    }
    this.bodies.push(part.body);
    if (!part.final) return undefined;
    this.finished = true;
    if (typeof part.fingerprint !== "string" || part.fingerprint === "") {
      throw new RepositoryAnswerError("the final part has no fingerprint");
    }
    return { text: this.bodies.join(""), fingerprint: part.fingerprint };
  }
}
