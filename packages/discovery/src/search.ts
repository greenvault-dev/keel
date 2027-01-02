import type { Reference, SearchHit } from "./types.ts";

// Words that say nothing about the subject of a question.
const FILLER = new Set(
  "a about add all also an and any app application are as at be build but by can component do does down each for from get give has have how i if in into is it its just keep library like make me my need needs new no of on one only or our out package should show so some that the their them then there they this to up use user users want way we what when where which while with without you your".split(
    " ",
  ),
);

/** One form for "streams", "streaming" and "streamed". */
function stem(word: string): string {
  const base = word.replace(/ies$/, "y").replace(/([^s])s$/, "$1");
  const cut = /^(.{4,}?)(?:ing|ed)$/.exec(base)?.[1];
  return cut === undefined ? base : cut.replace(/([^aeiouls])\1$/, "$1");
}

/** The words of a text. An identifier counts as a whole and by its parts. */
function words(text: string): string[] {
  return (text.match(/[A-Za-z0-9]+/g) ?? []).flatMap((raw) => {
    const parts = raw.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ");
    return [...new Set([raw, ...parts])].map((part) => stem(part.toLowerCase()));
  });
}

const subject = (text: string): string[] => [
  ...new Set(words(text).filter((word) => word.length > 1 && !FILLER.has(word))),
];

interface Entry {
  readonly hit: SearchHit;
  /** What the entry is about: a word counts as much as the strongest place that holds it. */
  readonly about: ReadonlyMap<string, number>;
  /** Mentions order the hits. They never make one. */
  readonly mentions: ReadonlySet<string>;
  readonly phrases: readonly string[];
  readonly bonus: number;
}

const NAME = 5,
  PLAIN = 4,
  SUMMARY = 2,
  SYMBOL = 1.5,
  /** The share of a question, by weight, that an entry has to be about. */
  SHARE = 0.5,
  /** A question of three words or more can name several needs, each with an owner of its own. */
  SHARE_OF_SEVERAL = 0.3;

function weigh(fields: readonly (readonly [weight: number, text: string])[]): Map<string, number> {
  const about = new Map<string, number>();
  for (const [weight, text] of fields)
    for (const word of words(text)) about.set(word, Math.max(about.get(word) ?? 0, weight));
  return about;
}

const spaced = (text: string): string => ` ${words(text).join(" ")} `;
/** A name of several words answers a question that holds it. A single word can mean something else there. */
const several = (names: readonly string[]): string[] =>
  names.map(spaced).filter((name) => name.trim().includes(" "));

/** Builds the search over one reference. It finds nothing for a question that no entry is about. */
export function createSearch(reference: Reference): (query: string) => readonly SearchHit[] {
  const entries: Entry[] = [
    ...reference.packages.map(
      (p): Entry => ({
        hit: { kind: "package", name: p.name, summary: p.use ?? p.purpose },
        about: weigh([
          [NAME, p.name],
          [PLAIN, [p.use ?? "", ...p.words].join(" ")],
          [SUMMARY, p.purpose],
          [SYMBOL, p.exports.flatMap((e) => e.symbols).join(" ")],
        ]),
        mentions: new Set(words(p.readme)),
        phrases: several([p.name, ...p.words]),
        bonus: p.distribution === "design" || p.distribution === "tool" ? -2 : 0,
      }),
    ),
    ...reference.components.map(
      (c): Entry => ({
        hit: { kind: "component", name: c.component, summary: c.summary },
        about: weigh([
          [NAME, `${c.component} ${c.id}`],
          [PLAIN, (reference.componentWords[c.id] ?? []).join(" ")],
          [SUMMARY, c.summary],
        ]),
        mentions: new Set(words([...c.props.map((p) => p.name), ...c.states].join(" "))),
        phrases: several([c.id, ...(reference.componentWords[c.id] ?? [])]),
        bonus: 0,
      }),
    ),
  ];
  const spread = new Map<string, number>();
  for (const { about } of entries)
    for (const word of about.keys()) spread.set(word, (spread.get(word) ?? 0) + 1);
  // A word that few entries share says more. One that no entry knows says the most, and no entry can answer it.
  const rarity = (word: string): number => Math.log(1 + entries.length / (spread.get(word) ?? 0.5));
  const code = reference.examples.map((e) => ({ ...e, words: new Set(words(e.code)) }));

  return (query) => {
    const asked = subject(query);
    const last = asked.at(-1);
    const needed =
      asked.reduce((sum, word) => sum + rarity(word), 0) *
      (asked.length > 2 ? SHARE_OF_SEVERAL : SHARE);
    const text = spaced(query);
    // While somebody types, the last word is the start of one.
    const start = (about: ReadonlyMap<string, number>, word: string): number =>
      word === last && word.length > 2 && !spread.has(word)
        ? Math.max(0, ...[...about].map(([w, weight]) => (w.startsWith(word) ? weight / 2 : 0)))
        : 0;
    const hits: { readonly hit: SearchHit; readonly score: number }[] = [];
    for (const { hit, about, mentions, phrases, bonus } of entries) {
      let share = 0,
        score = bonus;
      for (const word of asked) {
        const weight = about.get(word) ?? start(about, word);
        if (weight > 0) share += rarity(word);
        score += rarity(word) * (weight || (mentions.has(word) ? 0.25 : 0));
      }
      const phrase = phrases.some((p) => text.includes(p));
      if (phrase) score += 12;
      if (share > 0 && (phrase || share >= needed)) hits.push({ hit, score });
    }
    for (const e of code) {
      if (asked.length === 0 || !asked.every((word) => e.words.has(word))) continue;
      const line = e.code
        .split("\n")
        .find((part) => words(part).some((word) => asked.includes(word)));
      hits.push({
        hit: { kind: "example", name: e.package, summary: (line ?? "").trim().slice(0, 120) },
        score: 0,
      });
    }
    return hits.toSorted((a, b) => b.score - a.score).map((x) => x.hit);
  };
}
