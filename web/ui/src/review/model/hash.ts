/** A 53-bit content hash (cyrb53, public domain). It names cached work; it is no security boundary. */
export class ContentHash {
  private a = 0xdeadbeef;
  private b = 0x41c6ce57;

  add(text: string): this {
    let { a, b } = this;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      a = Math.imul(a ^ code, 2654435761);
      b = Math.imul(b ^ code, 1597334677);
    }
    // The end of a part counts, so ["ab", "c"] and ["a", "bc"] differ.
    this.a = Math.imul(a ^ 0x1f, 2654435761);
    this.b = Math.imul(b ^ 0x1f, 1597334677);
    return this;
  }

  value(): string {
    const a = Math.imul(this.a ^ (this.a >>> 16), 2246822507) ^ Math.imul(this.b ^ (this.b >>> 13), 3266489909);
    const b = Math.imul(this.b ^ (this.b >>> 16), 2246822507) ^ Math.imul(this.a ^ (this.a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }
}
