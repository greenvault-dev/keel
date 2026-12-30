// What a message asks for, in English or German. It knows a few requests and guesses none: an unclear figure is
// reported as unclear, so that the assistant asks instead of writing a wrong one.
import { wholeNumber } from "./figures.ts";

export type Language = "en" | "de";
export interface Figures {
  /** Every team or measure with exactly one whole number. */
  named: Map<string, number>;
  /** Named without a number, or with something that is no single whole number. */
  unclear: string[];
  /** A number stands there, and nothing says what it is for. */
  loose: boolean;
}
export type Topic = "leader" | "total" | "reserve" | "share" | "check";
/** It is answered and changes nothing. */
export type Question =
  /** Who got what so far. */
  { kind: "sent" } | { kind: "ask"; topic: Topic } | { kind: "ask"; name: string };
type Act =
  /** `send` and `note` were asked for as well and are left for another message. */
  | { kind: "correct"; figures: Figures; suggest: boolean; send: boolean; note?: boolean }
  | { kind: "draft" }
  /** Compare the report with the team logs and correct it. `send` asks for it to go out afterwards. */
  | {
      kind: "check";
      figures: Figures;
      /** In a task of its own, while the chat stays free. */
      background: boolean;
      suggest: boolean;
      send: boolean;
      to?: string | undefined;
    }
  | { kind: "note"; source: boolean; suggest: boolean; text?: string | undefined }
  /** With `asIs` also when the total or a sentence does not fit the table. */
  | {
      kind: "send";
      to?: string | undefined;
      revision?: number | "approved" | undefined;
      asIs?: boolean | undefined;
    }
  | { kind: "no" }
  | { kind: "unknown" };
export type Request = (Act | Question) & {
  /** The questions that came along with it. */
  also?: readonly Question[];
  /** What else the message holds and the assistant cannot do or answer. */
  beyond?: "work" | "question";
};
/** What the assistant asked last, so that a bare name, a source or a yes is an answer to it. */
export type Pending = "recipient" | "draft" | "source" | "note" | "unfit" | undefined;

const german =
  /[äöüß]|\b(?:hat|setze?|zelle|arbeitsmappe|auswahl|und|nicht|bitte|ist|das|ein|eine|einen|wie|wer|wen|welche\w*|statt|auf|den|dem|mit|ja|nein|rot|blau|bericht\w*|entwurf|notiz|hinweis|korrigier\w*|berichtig\w*|aktualisier\w*|schick\w*|sende|senden|schreib\w*|schlag\w*|vorschl\w*|summe|gesamt|insgesamt|reserve bleib\w*|einheiten|alles|noch|wir|warum|quelle\w*|zahlen|stimm\w*|passt)\b/i;
const english =
  /\b(?:explain|cell|workbook|selection|the|and|is|it|to|who|which|what|how|please|yes|no|not|correct|fix|update|suggest|send|email|write|add|made|red|blue|report|draft|units?|does|are|we|why|change|set|source)\b/i;
export function languageOf(text: string): Language | undefined {
  return german.test(text) ? "de" : english.test(text) ? "en" : undefined;
}

const teams: Readonly<Record<string, RegExp>> = {
  Red: /^(?:red|rot|rote[nmrs]?)$/i,
  Blue: /^(?:blue|blau|blaue[nmrs]?)$/i,
  Gold: /^gold$/i,
};
const plan = /^(?:plan|planned|capacity|geplant\w*|kapazität)$/i;
const measures: Readonly<Record<string, RegExp>> = {
  Produced:
    /^(?:total|sum|shift|output|production|produced|gesamt\w*|insgesamt|summe|schicht|produktion|produziert\w*)$/i,
  Planned: plan,
};
const nameIn = (word: string, of: typeof teams) =>
  Object.keys(of).find((name) => of[name]?.test(word));

/** Words that stand before a number without naming a team. German writes every noun with a capital. */
const plain =
  /^(?:the|its?|that|this|they|we|i|you|a|an|in|on|at|for|with|now|then|sorry|actually|please|hello|hi|edit|teams?|units?|figures?|numbers?|tally|final|report|draft|note|der|die|das|den|dem|es|er|sie|ich|wir|bitte|für|im|jetzt|hallo|nein|ja|zahl(?:en)?|wert|stand|stück|einheiten|bericht|notiz|quelle|reserve|\p{L}*schicht|endgültige\w*|(?:korrigier|berichtig|änder|setz|mach|schlag|aktualisier|trag)\w*)$/iu;
/** What can stand between a name and its number. After any other word a number no longer belongs to a name that the
 * assistant does not know, so “the storm on line 3” names no team. */
const linking =
  /^(?:is|are|was|were|be|has|had|have|made|makes?|got|gets?|reached|produced|did|should|to|at|with|only|now|the|teams?|units?|ist|sind|war|waren|hat|hatte|haben|macht\w*|schaffte\w*|soll|auf|mit|bei|nur|jetzt|einheiten|stück)$/iu;
/** The other words of a message that is about figures and nothing else. */
const vague =
  /^(?:not|no|nicht|or|oder|and|und|but|aber|by|um|from|von|wrong|off|falsch|many|much|more|less|fewer|viele?|mehr|weniger|about|around|ungefähr|etwa|again|noch|auch|too|also|can|could|would|will|kann\w*|könnt\w*|du|of)$/iu;
const joins = /^(?:and|but|und|aber|while|sowie|[,:;.!?&\n])$/i;
const amount = "[-−]?\\d(?:[\\d.,]*\\d)?";
const old = new RegExp(
  `\\b(?:not|nicht|statt|anstatt|instead of|rather than|from|von)\\s+(?:the\\s+|den\\s+)?${amount}(?!\\s*(?:units?\\s+|einheiten\\s+|stück\\s+)?(?:more|less|mehr|weniger))|\\b(?:was|war)\\s+${amount}(?=,?\\s*(?:but |and |aber |und )?(?:it )?(?:should|is|now|soll|ist|sind|jetzt)\\b)`,
  "giu",
);
const relative = new RegExp(
  `\\b(?:by|um)\\s+${amount}|${amount}\\s+(?:\\p{L}+\\s+)?(?:more|less|fewer|mehr|weniger)(?!\\p{L})`,
  "giu",
);
const reversed = new RegExp(
  `(${amount})\\s+(?:(?:units?|einheiten|stück)\\s+)?(?:for|für|by|von|bei)\\s+(?:the\\s+)?(?:team\\s+)?(?!plan|geplant|capacity|kapazität)(\\p{L}+)`,
  "giu",
);
/** Numbers that count or name something else: “line 3”, “2 hours”. */
const elsewise = new RegExp(
  `\\b\\d{1,2}:\\d\\d\\b|(?<!\\p{L})(?:revision|version|shift|schicht|week|woche|line|linie|machine|maschine|pump|pumpe|page|seite|room|raum|hall|halle)\\s+\\d+|${amount}\\s*(?:h|hours?|min|minutes?|days?|people|sentences?|uhr|stunden?|minuten?|tagen?|tage|leute|sätzen?|sätze)(?!\\p{L})`,
  "giu",
);
const token = new RegExp(`${amount}(?:\\s?%)?|\\p{L}[\\p{L}\\p{N}]*|[,:;.!?&\\n]`, "gu");

/** Each number belongs to the team named last before it in the same part of the sentence. */
export function figuresIn(text: string): Figures {
  const seen = new Map<string, (number | undefined)[]>();
  const loose: (number | undefined)[] = [];
  const words =
    text
      .replace(elsewise, " ")
      .replace(/(?<!\p{L})(plan|kapazität)\s+von(?!\p{L})/giu, "$1")
      .replace(old, " ")
      // How much more or less is no figure for the table.
      .replace(relative, " NaN ")
      .replace(reversed, "$2 $1 ;")
      .match(token) ?? [];
  // Beside teams, a number after “shift” or “total” can still be a team’s. Only the plan stands for itself.
  const perTeam = words.some((word) => nameIn(word, teams));
  const known = perTeam ? { ...teams, Planned: plan } : { ...teams, ...measures };
  let subject: { name: string; known: boolean } | "several" | undefined;
  let open = false;
  words.forEach((word, i) => {
    const isNumber = /^[-−\d]/.test(word) || word === "NaN";
    if (isNumber) {
      if (word.endsWith("%")) return;
      const value = wholeNumber(word);
      if (!subject || subject === "several") loose.push(value);
      else seen.set(subject.name, [...(seen.get(subject.name) ?? []), value]);
      open = false;
      return;
    }
    if (joins.test(word)) {
      const next = words[i + 1] ?? "";
      // “Gold: 160” and “Gold: from 170 to 160” are about Gold. “For the night shift: Alpha 40” is about Alpha.
      if (word === ":" ? /^\p{Lu}/u.test(next) : !/^[-−\d]/.test(next)) subject = undefined;
      open = false;
      return;
    }
    const name = nameIn(word, known);
    // “Blue planned 165” is about Blue.
    if (perTeam && open && name === "Planned") return;
    if (name) {
      if (!seen.has(name)) seen.set(name, []);
      const other = open && subject && subject !== "several" && subject.name !== name;
      subject = other ? "several" : { name, known: true };
      open = true;
    } else if (subject && (subject === "several" || subject.known)) {
      return;
    } else if (/^\p{Lu}/u.test(word) && !plain.test(word) && !starts.test(word)) {
      if (!nameIn(word, measures)) subject = { name: word, known: false };
    } else if (!linking.test(word)) subject = undefined;
  });
  const bare = [...seen].filter(([, values]) => !values.length);
  // “Blue is wrong. It made 165.”
  if (bare.length === 1 && loose.length === 1 && bare[0]) seen.set(bare[0][0], loose.splice(0));
  const named = new Map<string, number>();
  const unclear: string[] = [];
  for (const [name, values] of seen) {
    // “Correct the shift report” names no figure.
    if (!values.length && name in measures) continue;
    const [value, ...more] = new Set(values);
    if (value === undefined || more.length) unclear.push(name);
    else named.set(name, value);
  }
  return { named, unclear, loose: loose.length > 0 };
}

/** “Blue made many units” is about a figure. “Put my sentence after the one about Blue” is not. */
function onlyFigures(text: string): boolean {
  const known = [plain, linking, vague, starts];
  return (text.match(/\p{L}+/gu) ?? []).every(
    (word) => nameIn(word, { ...teams, ...measures }) || known.some((words) => words.test(word)),
  );
}

const verbs = {
  suggest: /\b(?:suggest(?:ions?)?|vorschl\w*)|\bschlag\w*\b.*\bvor\b/i,
  correct:
    /\b(?:correct|fix|update|adjust|recalculate|(?:korrigier|berichtig|aktualisier)(?:e|en)?|korrektur\w*|passe?\b.*\ban|anpassen)\b/i,
  send: /\b(?:send|e-?mail|mail|forward|share|schick\w*|sende|senden|verschick\w*|maile?)\b/i,
  draft: /\b(?:draft|entwurf|write|schreib\w*)\b/i,
  note: /\b(?:note|reminder|notiz|hinweis|source|quellen?\w*)\b/i,
};
const source = /\b(?:source|quellen?\w*)\b/i;
const wholeReport =
  /(?<!\p{L})(?:report|note|draft|figures|numbers|totals?|tally|sentences|table|changes|corrections?|it|everything|bericht|notiz|entwurf|zahlen|summen?|sätze|tabelle|änderung(?:en)?|korrektur(?:en)?|vorschläge|es|ihn|alles)(?!\p{L})/iu;
/** Work that the assistant does not know, so that “Correct the title” corrects no figures. */
const foreign =
  /title|heading|headline|spelling|typo|grammar|translat|delet|remov|shorten|titel|überschrift|rechtschreib|tippfehler|grammatik|übersetz|kürz|lösch|entfern/iu;
const elsewhere = new RegExp(
  `${foreign.source}|wording|style|tone|chart|picture|image|short|long|formulier|stil|diagramm|bild|läng`,
  "iu",
);

/** The verbs that open a request, also one for work that the assistant does not know. */
const orders =
  "(?:change|set|make|put|correct|fix|update|adjust|recalculate|add|write|suggest|send|e-?mail|mail|move|swap|insert|delete|remove|rename|replace|rewrite|shorten|translate|create|änder|setz|mach|korrigier|berichtig|aktualisier|füg|ergänz|schreib|schick|send|schlag|verschieb|stell|tausch|lösch|entfern|ersetz|kürz|übersetz|erstell)e?";
const tells =
  "(?:(?:tell|show|give|remind)\\s+me|say|explain|(?:sag|nenn|zeig|erklär)e?(?:\\s+mir)?)";
const wonders =
  "(?:who|whom|which|what|how|where|why|when|wer|wen|wem|welche\\p{L}*|wie|wieviel|was|wo|warum|wieso|wann)";
const words = (list: string, before = "^") => new RegExp(`${before}${list}(?!\\p{L})`, "iu");
const asks = words(
  `(?:${wonders}|did|does|is|are|has|have|should|shall|may|do\\s+(?:the|all|we|they|these|i)|(?:an|to)\\s+(?:wen|whom)|hat|haben|ist|sind|soll|sollen|sollte\\p{L}*|muss|kann\\s+(?:ich|man)|stimmt|stimmen)`,
);
const asksFor = words(tells);
const could = "(?:(?:can|could|would|will)\\s+you|(?:kannst|könntest|würdest|magst)\\s+du)";
const politely = words(`(?:${could}(?:\\s+(?:please|bitte))?|please|bitte)`);
const starts = words(orders);
const joined = /^(?:(?:and|but|so|then|also|und|aber|dann|[,\s])\s*)+(?!\p{L}*[’'])/iu;
/** Between two sentences, and before “and send it”, “, please send it”, “, can you send it?” or “and who leads”. */
const between = new RegExp(
  `(?<=[.!?])\\s+|(?=\\n)|\\s+(?=(?:and|but|und|aber)\\s+(?:(?:then|please|dann|bitte)\\s+)?(?:${orders}|${tells}|${wonders})(?!\\p{L}))|(?<=,)\\s+(?=(?:(?:then|please|dann|bitte)\\s+)?(?:${orders}|${wonders}|${could})(?!\\p{L}))`,
  "iu",
);
/** The words a request opens with, without “and”, “please” or “could you”. */
export const bare = (text: string) => text.trim().replace(joined, "").replace(politely, "").trim();
/** “Can you change it?” is a request. “Should I change it?” and “Blue is 165?” are questions. */
export function isQuestion(text: string): boolean {
  const opening = text.trim().replace(joined, "");
  if (asks.test(bare(text)) || asksFor.test(bare(text))) return true;
  return /\?\s*$/.test(text) && !politely.test(opening);
}

function questionOf(text: string): Question | undefined {
  if (
    /\b(?:sen[dt]|get|got|gets|receive\w*|bekommen|bekam|erhalten|erhielt|geschickt|gesendet|ging)\b/i.test(
      text,
    )
  )
    return { kind: "sent" };
  const topics: readonly [Topic, RegExp][] = [
    ["leader", /\b(?:lead\w*|led|ahead|most|best|führ\w*|geführt|vorn\w*|meisten)\b/iu],
    [
      "check",
      /\b(?:adds? up|match\w*|fits?|consistent|correct|right|korrigier\w*|stimm\w*|pass(?:t|en)|richtig|korrekt|geht\b.*\bauf)\b/iu,
    ],
    [
      "reserve",
      /\b(?:reserve|remain\w*|spare|left|fehl\w*)\b|übrig|\b(?:below|under|short of|behind|unter|hinter|bis zum)\b.*\bplan/iu,
    ],
    ["share", /\b(?:utili\w*|share|percent\w*|auslastung|anteil|prozent)\b/i],
    ["total", /\b(?:total|sum|altogether|overall|insgesamt|gesamt\w*|summe|zusammen|plan)\b/i],
  ];
  const topic = topics.find(([, known]) => known.test(text))?.[0];
  const team = text.match(/\p{L}+/gu)?.flatMap((word) => nameIn(word, teams) ?? [])[0];
  if (team && topic !== "leader") return { kind: "ask", name: team };
  return topic && { kind: "ask", topic };
}

/** What a note is to say, with a capital and a full stop. */
function line(text: string): string {
  const said = text
    .trim()
    .replace(/^[“”„"']|[“”"']$/gu, "")
    .replace(/^(?:(?:the|die)\s+)?(?:source|quelle)\s*(?:is\s|ist\s|:)\s*/iu, "");
  const written = said.charAt(0).toUpperCase() + said.slice(1);
  return /[.!?]$/.test(written) ? written : written + ".";
}
/** “Add a source note: counter of line 3”. The author’s own words may hold a figure. */
const ownWords =
  /(?<!\p{L})(?:add|write|leave|suggest|name|ergänz|füg|schreib|schlag|nenn|gib)\p{L}*\s[^.!?]*?(?:note|reminder|notiz|hinweis|source|quellen?\p{L}*)(?:\s+(?:that says|that|saying|with the text|dass|mit dem text)\s|[^:.!?]{0,30}:|\s+(?=[“„"]))\s*(.+)$/isu;

/** “Send it as it is”, “Sende ihn so”. */
const asItIs =
  /(?<!\p{L})(?:as (?:it )?is|as it stands|anyway|trotzdem|(?:so )?wie (?:er|es) ist)(?!\p{L})|(?:^|(?<=\S\s))so(?=\s*[.!]?\s*$|\s+(?:an|to)\s)/iu;
/** “to Mira”, “an die Schichtleitung”, or the name right after the verb: “Send Mira the report”. */
function recipientIn(text: string): string | undefined {
  const after = text.slice(text.search(verbs.send)).replace(verbs.send, "").trim();
  const end =
    "(?=\\s+(?:please|now|today|and|to|by|via|bitte|jetzt|heute|und|per)\\b|[,;!?]|\\.(?:\\s|$)|$)";
  const to =
    after.match(new RegExp(`(?:^|\\s)(?:to|an)\\s+(.+?)${end}`, "iu")) ??
    after.match(
      /^((?:the |der |dem )?\p{L}+(?: \p{L}+)?)\s+(?:the|this|my|den|diesen|meinen)\s+(?:\p{L}+\s+)?(?:report|note|draft|revision|version|bericht|notiz|entwurf)\b/iu,
    ) ??
    after.match(/^(\p{Lu}[\p{L}@.-]*(?: \p{Lu}\p{L}*)*)[.!]?$/u);
  return cleanName(to?.[1]);
}
/** A name fit to be read back. Undefined for “me”, for the report itself and for a whole sentence. */
function cleanName(text: string | undefined): string | undefined {
  const name = text
    ?.trim()
    .replace(/[.!?\s]+$/, "")
    .replace(/^(?:(?:please|bitte|then|dann|ok(?:ay)?|and|und)[\s,]+)+/i, "")
    .replace(/^(?:to|an)\s+/i, "")
    .replace(/(?:[\s,]+(?:please|bitte|then|dann))+$/i, "")
    .replace(/^The\s/, "the ")
    // “Schicke der Schichtleitung …” reads “an die Schichtleitung” afterwards.
    .replace(/^der\s/i, "die ")
    .replace(/^dem\s/i, "den ");
  return name &&
    name.length < 60 &&
    name.split(/\s+/).length < 7 &&
    !/^(?:me|her|him|them|us|it|someone|somebody|mich|mir|sie|ihn|ihm|ihr|uns|es|jemand\w*|(?:the |den |diesen )?(?:report|revision|version|draft|bericht|entwurf)\b.*)$/i.test(
      name,
    )
    ? name
    : undefined;
}

const yes = /^(?:yes|yep|ok(?:ay)?|sure|please|go|do|ja|gern\w*|bitte|mach\w*)\b/i;
/** “Suggest the changes, don’t edit” and “do not send it yet” ask for nothing by these words. */
const declined =
  /\b(?:don['’]?t|do not|without)\s+\w+|\b(?:schick|send)\w*\s+(?:\p{L}+\s+){0,3}nicht(?!\p{L})/giu;
/** Whether a message takes a wish to send back: “Don’t send it”. */
export const keepsBack = (text: string): boolean =>
  (text.match(declined) ?? []).some((part) => verbs.send.test(part));

const logs = /(?<!\p{L})(?:(?:team|shift)[ -]?)?logs?(?!\p{L})|protokoll|logb[uü]ch/iu;
const compares =
  /(?<!\p{L})(?:check|compare|verify|reconcile|match|correct|fix|update|prüf\p{L}*|überprüf\p{L}*|kontrollier\p{L}*|vergleich\p{L}*|gleich\p{L}*|korrigier\p{L}*|berichtig\p{L}*)(?!\p{L})/iu;
const aside =
  /[,\s]*(?<!\p{L})(?:in the background|in (?:a|its own|another) (?:(?:separate|new) )?task(?: of its own)?|separately|im hintergrund|in einer (?:eigenen|neuen|anderen) aufgabe|nebenbei)(?!\p{L})/iu;
/** The words of a request without the wish to have it done in the background. */
export const withoutAside = (text: string): string => text.replace(aside, "").trim();

/** Only told to go on. The button says the same in the reader’s language. */
export const isGoOn = (text: string): boolean =>
  /^(?:please |bitte )?(?:continue|go on|carry on|resume|weiter|weitermachen|mach(?:e)? (?:bitte )?weiter|fahre fort)(?: please| bitte)?[.!\s]*$/iu.test(
    text,
  );
export const isEnough = (text: string): boolean =>
  /^(?:please |bitte )?(?:stop|cancel|never ?mind|abort|stopp|halt|abbrechen|brich ab|hör auf|lass es)(?: (?:it|this|that|please|bitte|das))*[.!\s]*$/iu.test(
    text,
  );

/** One request, read without the questions around it. */
function actOf(text: string, pending: Pending): Act {
  const wanted = text.replace(declined, " ");
  const suggest = verbs.suggest.test(wanted);
  const send = verbs.send.test(wanted);
  if (logs.test(wanted) && (compares.test(wanted) || suggest) && !verbs.note.test(wanted))
    return {
      kind: "check",
      figures: figuresIn(wanted),
      background: aside.test(wanted),
      suggest,
      send,
      to: send ? recipientIn(withoutAside(wanted)) : undefined,
    };
  const fix = suggest || verbs.correct.test(wanted);
  const figures = figuresIn(wanted);
  const noting =
    verbs.note.test(wanted) && !verbs.correct.test(wanted) && !/chang|änderung/i.test(wanted);
  const note =
    /(?<!\p{L})(?:add|write|ergänz|füg|schreib)\p{L}*\s[^.!?]*\b(?:note|reminder|notiz|hinweis|source|quelle)/iu;
  const generic = fix && !noting && wholeReport.test(wanted) && !elsewhere.test(wanted);
  if (figures.named.size || (figures.unclear.length && fix) || generic)
    return {
      kind: "correct",
      figures,
      suggest,
      // It was to be sent when the assistant asked whether to correct it first.
      send: send || pending === "unfit",
      ...(note.test(wanted) && { note: true }),
    };
  const asIs = asItIs.test(wanted) || (send && pending === "unfit");
  if (send || (asIs && pending === "unfit")) {
    const revision = /\b(?:revision|version)\s+(\d{1,4})\b/i.exec(wanted)?.[1];
    return {
      kind: "send",
      to: recipientIn(wanted.replace(asItIs, " ")),
      revision:
        revision !== undefined
          ? Number(revision)
          : /\b(?:approved|freigegeben\w*|genehmigt\w*)\s+(?:revision|version|report|copy|bericht|fassung|kopie)\b/i.test(
                wanted,
              )
            ? "approved"
            : undefined,
      ...(asIs && { asIs }),
    };
  }
  if (noting && !elsewhere.test(wanted))
    return { kind: "note", source: source.test(wanted), suggest };
  if (verbs.draft.test(wanted)) return { kind: "draft" };
  if ((figures.unclear.length || figures.loose) && onlyFigures(wanted))
    return { kind: "correct", figures, suggest, send };
  if (pending === "unfit" && yes.test(text))
    return { kind: "correct", figures, suggest: false, send: true };
  const to = pending === "recipient" && cleanName(text);
  return to ? { kind: "send", to } : { kind: "unknown" };
}

const adds =
  /(?<!\p{L})(?:add|insert|ergänz\p{L}*|füg\p{L}*)\s.*(?<!\p{L})(?:rows?|columns?|sentences?|paragraphs?|zeilen?|spalten?|satz|sätze|absatz|absätze)(?!\p{L})/isu;
const moves =
  /(?<!\p{L})(?:put|set|setz\p{L}*|stell\p{L}*)\s.*(?<!\p{L})(?:first|last|before|after|above|below|behind|under|top|bottom|beginning|end|nach|vor|hinter|unter|über|zuerst|anfang|ende|oben|unten)(?!\p{L})/isu;
const wish = /(?<!\p{L})(?:should|must|needs?|want|sollt?e?n?|muss|müssen|möchte)(?!\p{L})/iu;
/** Whether a part of a message asks for work that the assistant does not know, such as moving a sentence. */
function isForeign(part: string): boolean {
  if (adds.test(part) && !verbs.note.test(part)) return true;
  if (figuresIn(part).named.size) return false;
  if (moves.test(part)) return true;
  const asked = starts.test(bare(part)) || wish.test(part) || foreign.test(part);
  return asked && actOf(part, undefined).kind === "unknown";
}
/** “Please correct that” behind a figure asks for nothing more. */
const again = words(
  "(?:correct|fix|update|adjust|change|korrigier|berichtig|aktualisier|änder)e?(?:\\s+(?:that|this|it|the report|das|dies|es|den bericht|please|bitte|too|also|auch|accordingly|entsprechend))*[\\s.!?]*$",
);
/** What a draft is to be about. The assistant writes only what follows from figures. */
const subjectOf =
  /(?<!\p{L})(?:about|on|regarding|for|über|zum|zur|für)\s+(?!(?:me|us|mich|uns)(?!\p{L}))\p{L}/iu;

export function requestOf(prompt: string, pending?: Pending): Request {
  const text = prompt.trim();
  if (
    pending &&
    /^(?:no|nope|nobody|never ?mind|cancel|nein|niemand\w*|abbrechen|egal)\b/i.test(text) &&
    // “No, send it as it is”
    !(pending === "unfit" && actOf(text, pending).kind !== "unknown")
  )
    return { kind: "no" };
  if (pending === "draft" && yes.test(text)) return { kind: "draft" };
  if (pending === "unfit" && asItIs.test(text)) return actOf(text, pending);
  if (
    (pending === "source" || pending === "note") &&
    !isQuestion(text) &&
    !starts.test(bare(text)) &&
    ![...figuresIn(text).named.keys()].some((name) => name in teams)
  )
    return { kind: "note", source: pending === "source", suggest: false, text: line(text) };

  const found = ownWords.exec(text);
  const lead = found ? text.slice(0, found.index) : text;
  // “Should I add a note: …”
  const own = found && !isQuestion(lead.split(/(?<=[.!?])\s+/).at(-1) ?? "") ? found[1] : undefined;
  const parts = (own === undefined ? text : lead).split(between).filter((part) => part.trim());
  const questions = parts.filter(isQuestion);
  const asked = parts.filter((part) => !isQuestion(part));
  const figures = asked.some((part) => figuresIn(part).named.size);
  const foreigners = asked.filter(
    (part) => !(figures && again.test(bare(part))) && isForeign(part),
  );
  const rest = asked.filter((part) => !foreigners.includes(part)).join(" ");
  const left = foreigners.length > 0;
  const also = questions.flatMap((question) => questionOf(question) ?? []);
  let act = actOf(rest.trim(), pending);
  if (own !== undefined) {
    const order = text.slice(0, -own.length);
    const wants = order.slice(lead.length);
    act =
      act.kind === "correct"
        ? { ...act, note: true }
        : {
            kind: "note",
            source: source.test(wants),
            suggest: verbs.suggest.test(order),
            text: line(own),
          };
  }
  const [first, ...more] = also;
  if (act.kind === "unknown" && first)
    return {
      ...first,
      ...(more.length > 0 && { also: more }),
      ...(left && { beyond: "work" as const }),
    };
  if (act.kind === "unknown") return act;
  const beyond =
    left ||
    (act.kind === "correct" && act.figures.named.size > 0 && foreign.test(rest)) ||
    (act.kind === "draft" && subjectOf.test(rest))
      ? "work"
      : questions.length > 0 && !also.length
        ? "question"
        : undefined;
  return { ...act, ...(also.length > 0 && { also }), ...(beyond && { beyond }) };
}
