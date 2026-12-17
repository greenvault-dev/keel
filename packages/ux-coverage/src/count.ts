export function count(
  n: number,
  noun: "journey" | "variant" | "conflict" | "open finding" | "comparison",
): string {
  return n + " " + noun + (n === 1 ? "" : "s");
}
