import { data } from "#reference";
import type { Reference, SearchHit } from "./types.ts";

export * from "./types.ts";

export const reference: Reference = data;

function words(text: string): string[] {
  return (
    text
      .toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.map((word) => word.replace(/s$/, ""))
      .filter(
        (word) => word.length > 1 && !["with", "the", "for", "and", "to", "in"].includes(word),
      ) ?? []
  );
}

/** Rank names before descriptions and descriptions before incidental mentions. */
export function search(query: string): readonly SearchHit[] {
  const terms = new Set(words(query));
  const hits: { hit: SearchHit; score: number }[] = [];
  function add(hit: SearchHit, body: string, bonus = 0) {
    const name = hit.kind === "example" ? "" : hit.name.toLowerCase();
    const summary = hit.kind === "example" ? "" : hit.summary.toLowerCase();
    const text = body.toLowerCase();
    let score = 0;
    for (const term of terms) {
      score +=
        name === term
          ? 20
          : name.includes(term)
            ? 9
            : summary.includes(term)
              ? 4
              : text.includes(term)
                ? 1
                : 0;
    }
    if (score) hits.push({ hit, score: score + bonus });
  }
  for (const p of reference.packages) {
    add(
      { kind: "package", name: p.name, summary: p.purpose },
      [p.domain, ...p.exports.flatMap((e) => e.symbols), p.readme].join(" "),
      p.distribution === "design"
        ? -1
        : p.exports.some((e) => e.symbols.some((s) => s.toLowerCase() === query.toLowerCase()))
          ? 20
          : 0,
    );
  }
  for (const c of reference.components) {
    add(
      { kind: "component", name: c.component, summary: c.summary },
      [c.id, ...c.props.map((p) => p.name), ...c.states, ...c.events.map((e) => e.name)].join(" "),
    );
  }
  for (const e of reference.examples) {
    const line = e.code
      .split("\n")
      .find((part) => [...terms].some((term) => part.toLowerCase().includes(term)));
    if (line)
      add({ kind: "example", name: e.package, summary: line.trim().slice(0, 120) }, e.code, 0);
  }
  return hits
    .filter((x) => x.score > 0)
    .toSorted((a, b) => b.score - a.score)
    .map((x) => x.hit);
}
