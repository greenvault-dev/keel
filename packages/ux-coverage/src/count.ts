export function count(
  n: number,
  noun: "journey" | "variant" | "conflict" | "open finding",
): string {
  return n + " " + noun + (n === 1 ? "" : "s");
}
