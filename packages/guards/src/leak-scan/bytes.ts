// The binary test and NUL lines, shared by the engine and the leak scan. Part of the dependency-free leak layer.

/** More than this many NULs, and more than 1 percent, make a file binary; fewer is a stray NUL in text. */
export const NUL_FLOOR = 16;

/** Binary means not valid UTF-8, or more than NUL_FLOOR NULs that are also more than 1 percent of the bytes. */
export function isBinary(bytes: Uint8Array): boolean {
  let nuls = 0;
  for (const byte of bytes) if (byte === 0) nuls++;
  if (nuls > NUL_FLOOR && nuls > bytes.length / 100) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return false;
  } catch {
    return true;
  }
}

/** The 1-based numbers of the lines that hold a NUL. */
export function nulLines(text: string): number[] {
  const out: number[] = [];
  text.split("\n").forEach((line, index) => {
    if (line.includes("\0")) out.push(index + 1);
  });
  return out;
}
