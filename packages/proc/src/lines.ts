// The one line framing of proc: child output, a service log and the session socket all arrive in chunks and
// are read as lines. Bytes are decoded as UTF-8 across chunk borders; a line is given without its "\n" and
// without a "\r" before it; the unterminated rest waits for more, or for end().
import { StringDecoder } from "node:string_decoder";

const stripCr = (line: string): string => (line.endsWith("\r") ? line.slice(0, -1) : line);

export class LineSplitter {
  private readonly decoder = new StringDecoder("utf8");
  private readonly emit: (line: string) => void;
  private partial = "";
  constructor(emit: (line: string) => void) {
    this.emit = emit;
  }
  /** Adds a chunk; calls emit with every line it completes. Returns the decoded text of the chunk. */
  push(chunk: Buffer | string): string {
    const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    this.add(text);
    return text;
  }
  /** The unterminated rest so far, not yet emitted. */
  get pending(): string {
    return stripCr(this.partial);
  }
  /** The input ended: emits the unterminated rest, if any. Returns the text the decoder still held. */
  end(): string {
    const text = this.decoder.end();
    this.add(text);
    if (this.partial !== "") this.emit(stripCr(this.partial));
    this.partial = "";
    return text;
  }
  private add(s: string): void {
    if (s === "") return;
    const parts = (this.partial + s).split("\n");
    this.partial = parts.pop() ?? "";
    for (const line of parts) this.emit(stripCr(line));
  }
}

/** The last `capacity` lines, oldest first. */
export class LineTail {
  private readonly lines: string[] = [];
  private readonly capacity: number;
  constructor(capacity: number) {
    this.capacity = capacity;
  }
  push(line: string): void {
    this.lines.push(line);
    if (this.lines.length > this.capacity) this.lines.shift();
  }
  /** A copy of the kept lines, with an unterminated rest after them when one is given. */
  snapshot(pending = ""): string[] {
    return pending === "" ? [...this.lines] : [...this.lines, pending];
  }
}
