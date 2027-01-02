import { type ToolFact, type ToolFormat, toolFormat } from "@keel-kit/chat-state";
import { type CopyNamespace, defineCopy, msg } from "@keel-kit/copy";
import {
  type DocumentState,
  documentStatus,
  draftRevision,
  savedRevisions,
} from "@keel-kit/documents";
import { reportCopy, versionName } from "@keel-kit/report-ui/commands";
import { discrepancies } from "./figures.ts";
import { addressed } from "./people.ts";
import {
  ChangesSchema,
  DRAFT,
  MOVED,
  SEND_TOOL,
  StartSchema,
  slideTools,
  UNSAVED,
  VERSION,
  WAITS,
  workbookTools,
} from "./tools.ts";

const messages = {
  inspectLinks: "Source and affected places",
  useValues: "Insert in report",
  linked: "Inserted and saved in the report. Open its draft to create a presentation.",
  updatedLinks: "Draft updated.",
  outdated: "Couldn’t update. Reopen to check the latest draft and access.",
  layout: "Layout",
  reportLarge: "Report large",
  chatLarge: "Chat large",
  chatSide: "Chat at the side",
  reportSide: "Report at the side",
  left: "Left",
  right: "Right",
  rail: "Task list",
  swap: "Swap report and chat",
  suggestOnly: "Assistant only suggests changes to this report",
  colours: "Colours",
  system: "System",
  light: "Light",
  dark: "Dark",
  language: "Language",
  native: "Right-click opens the browser’s own menu",
  trial: "Try what can go wrong",
  access: "Read only",
  hide: "No access to the chat",
  failure: "Let the next save fail",
  failureSet: "The next save will fail once. Your text stays, and you can try again.",
  panel: "Let the next report fail to open",
  panelSet: "The next report you open will not load at once.",
  stale: "Change a sentence as someone else",
  staleSet: "Someone else changed a sentence in the report.",
  error: "This did not work. Try again.",
  ask: "Try “Correct the report”",
  askFigure: "Try “Blue made 165, not 150”",
  askWorkbook: "Try “Explain E5” or “Gold made 145”",
  startPresentation: "New presentation",
  topic: "Presentation topic",
  draftDeck: "Start with three discussion slides. Ask in chat to change the selected slide.",
  createPresentation: "Create presentation",
  askSlide: "Try “Suggest a question” or “Set title to Next steps”",
  slideRead: "Read slide",
  slideReadAsk: "Read the selected slide?",
  slideReadNow: "Reading slide…",
  slideReadDone: "Read slide",
  slideEdit: "Edit slide",
  slideEditAsk: "Edit the selected slide?",
  slideEditNow: "Editing slide…",
  slideEditDone: "Edited slide",
  slideSuggest: "Suggest slide changes",
  slideSuggestAsk: "Suggest changes to the selected slide?",
  slideSuggestNow: "Suggesting slide changes…",
  slideSuggestDone: "Suggested slide changes",
  bookRead: "Read workbook",
  bookReadAsk: "Read the workbook?",
  bookReadNow: "Reading workbook…",
  bookReadDone: "Read workbook",
  bookEdit: "Edit cells",
  bookEditAsk: "Edit these cells?",
  bookEditNow: "Editing cells…",
  bookEditDone: "Edited cells",
  bookSuggest: "Suggest cell changes",
  bookSuggestAsk: "Suggest these cell changes?",
  bookSuggestNow: "Suggesting cell changes…",
  bookSuggestDone: "Suggested cell changes",
  askCheck: "Try “Does it still add up?”",
  askLeader: "Try “Who led the shift?”",
  askNote: "Try “Add a note: figures checked”",
  askFirst: "Try “Write a first draft”",
  view: "What is shown",
  person: "You",
  assistant: "Assistant",
  read: "Read the report",
  readAsk: "Read the report?",
  readNow: "Reading the report…",
  readDone: "Looked at the report",
  edit: "Edit the report",
  editAsk: "Edit the report?",
  editNow: "Editing the report…",
  editDone: "Edited the report",
  suggest: "Suggest changes",
  suggestAsk: "Suggest changes to the report?",
  suggestNow: "Suggesting changes…",
  suggestDone: "Suggested changes",
  send: "Send the report to {to}",
  sendAsk: "Send the report to {to}?",
  sendNow: "Sending the report to {to}…",
  sendDone: "Sent the report to {to}",
  sendTo: "To",
  sendReport: "Report",
  sendVersion: "Version",
  sendDraft: "The draft as it reads now",
  sendWithout: "Not included",
  newerDraft: "The draft has newer changes.",
  otherDraft: "The draft differs from this revision.",
  differs: "Does not match the table",
  total: "The total",
  sendHeld: "Not sent",
  heldMessage: "Your message came first. The assistant reads it before anything is sent.",
  heldMoved: "The figures changed after the assistant had read them.",
  sendUnsaved: "Nothing was sent, because your last change to the report could not be saved.",
  source: "Read the team logs",
  sourceAsk: "Read the team logs?",
  sourceNow: "Reading the team logs…",
  sourceDone: "Read the team logs",
  start: "Start a task",
  startAsk: "Start a task of its own?",
  startNow: "Starting a task…",
  startDone: "Started a task",
  startTitle: "Task",
  startRequest: "Request",
  sending: "Sending",
  sentTo: "sent to {to}",
  notSent: "not sent",
  limit: "Limit what each task may use",
  raise: "Raise and continue",
} as const;
export const exampleCopy: CopyNamespace<"reportExample", typeof messages> = defineCopy({
  id: "reportExample",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      inspectLinks: "Quelle und betroffene Stellen",
      useValues: "In Bericht einfügen",
      linked:
        "Im Bericht eingefügt und gespeichert. Öffne den Entwurf, um eine Präsentation zu erstellen.",
      updatedLinks: "Entwurf aktualisiert.",
      outdated:
        "Aktualisierung fehlgeschlagen. Öffne die Ansicht erneut und prüfe Entwurf und Zugriff.",
      layout: "Aufteilung",
      reportLarge: "Bericht groß",
      chatLarge: "Chat groß",
      chatSide: "Chat an der Seite",
      reportSide: "Bericht an der Seite",
      left: "Links",
      right: "Rechts",
      rail: "Aufgabenliste",
      swap: "Bericht und Chat tauschen",
      suggestOnly: "Assistent macht zu diesem Bericht nur Vorschläge",
      colours: "Farben",
      system: "System",
      light: "Hell",
      dark: "Dunkel",
      language: "Sprache",
      native: "Rechtsklick öffnet das Menü des Browsers",
      trial: "Ausprobieren, was schiefgehen kann",
      access: "Nur lesen",
      hide: "Kein Zugriff auf den Chat",
      failure: "Nächstes Speichern scheitern lassen",
      failureSet:
        "Das nächste Speichern schlägt einmal fehl. Dein Text bleibt, und du kannst es noch einmal versuchen.",
      panel: "Nächsten Bericht nicht öffnen lassen",
      panelSet: "Der nächste Bericht, den du öffnest, lädt nicht gleich.",
      stale: "Einen Satz als jemand anderes ändern",
      staleSet: "Jemand anderes hat einen Satz im Bericht geändert.",
      error: "Das hat nicht geklappt. Versuche es noch einmal.",
      ask: "Zum Beispiel „Korrigiere den Bericht“",
      askFigure: "Zum Beispiel „Blau hat 165, nicht 150“",
      askWorkbook: "Zum Beispiel „Erkläre E5“ oder „Gold hat 145“",
      startPresentation: "Neue Präsentation",
      topic: "Thema der Präsentation",
      draftDeck:
        "Beginne mit drei Diskussionsfolien. Im Chat kannst du die ausgewählte Folie ändern lassen.",
      createPresentation: "Präsentation erstellen",
      askSlide: "Zum Beispiel „Mach daraus eine Frage“ oder „Setze Titel auf Nächste Schritte“",
      slideRead: "Folie lesen",
      slideReadAsk: "Ausgewählte Folie lesen?",
      slideReadNow: "Liest die Folie…",
      slideReadDone: "Folie gelesen",
      slideEdit: "Folie bearbeiten",
      slideEditAsk: "Ausgewählte Folie bearbeiten?",
      slideEditNow: "Bearbeitet die Folie…",
      slideEditDone: "Folie bearbeitet",
      slideSuggest: "Änderungen an der Folie vorschlagen",
      slideSuggestAsk: "Änderungen an der ausgewählten Folie vorschlagen?",
      slideSuggestNow: "Schlägt Änderungen an der Folie vor…",
      slideSuggestDone: "Änderungen an der Folie vorgeschlagen",
      bookRead: "Arbeitsmappe lesen",
      bookReadAsk: "Arbeitsmappe lesen?",
      bookReadNow: "Liest die Arbeitsmappe…",
      bookReadDone: "Arbeitsmappe gelesen",
      bookEdit: "Zellen bearbeiten",
      bookEditAsk: "Diese Zellen bearbeiten?",
      bookEditNow: "Bearbeitet die Zellen…",
      bookEditDone: "Zellen bearbeitet",
      bookSuggest: "Zelländerungen vorschlagen",
      bookSuggestAsk: "Diese Zelländerungen vorschlagen?",
      bookSuggestNow: "Schlägt Zelländerungen vor…",
      bookSuggestDone: "Zelländerungen vorgeschlagen",
      askCheck: "Zum Beispiel „Stimmt noch alles?“",
      askLeader: "Zum Beispiel „Wer liegt vorn?“",
      askNote: "Zum Beispiel „Ergänze eine Notiz: Zahlen geprüft“",
      askFirst: "Zum Beispiel „Schreibe einen ersten Entwurf“",
      view: "Was zu sehen ist",
      person: "Du",
      assistant: "Assistent",
      read: "Bericht lesen",
      readAsk: "Bericht lesen?",
      readNow: "Liest den Bericht…",
      readDone: "Bericht gelesen",
      edit: "Bericht bearbeiten",
      editAsk: "Bericht bearbeiten?",
      editNow: "Bearbeitet den Bericht…",
      editDone: "Bericht bearbeitet",
      suggest: "Änderungen vorschlagen",
      suggestAsk: "Änderungen am Bericht vorschlagen?",
      suggestNow: "Schlägt Änderungen vor…",
      suggestDone: "Änderungen vorgeschlagen",
      send: "Bericht an {to} senden",
      sendAsk: "Bericht an {to} senden?",
      sendNow: "Sendet den Bericht an {to}…",
      sendDone: "Bericht an {to} gesendet",
      sendTo: "An",
      sendReport: "Bericht",
      sendVersion: "Stand",
      sendDraft: "Der Entwurf, wie er jetzt ist",
      sendWithout: "Nicht enthalten",
      newerDraft: "Der Entwurf enthält neuere Änderungen.",
      otherDraft: "Der Entwurf weicht von dieser Version ab.",
      differs: "Passt nicht zur Tabelle",
      total: "Die Summe",
      sendHeld: "Nicht gesendet",
      heldMessage: "Deine Nachricht ging vor. Der Assistent liest sie, bevor etwas gesendet wird.",
      heldMoved: "Die Zahlen haben sich geändert, nachdem der Assistent sie gelesen hatte.",
      sendUnsaved:
        "Gesendet wurde nichts, weil deine letzte Änderung am Bericht nicht gespeichert werden konnte.",
      source: "Teamprotokolle lesen",
      sourceAsk: "Teamprotokolle lesen?",
      sourceNow: "Liest die Teamprotokolle…",
      sourceDone: "Teamprotokolle gelesen",
      start: "Aufgabe starten",
      startAsk: "Eigene Aufgabe starten?",
      startNow: "Startet eine Aufgabe…",
      startDone: "Aufgabe gestartet",
      startTitle: "Aufgabe",
      startRequest: "Auftrag",
      sending: "Senden",
      sentTo: "an {to} gesendet",
      notSent: "nicht gesendet",
      limit: "Verbrauch jeder Aufgabe begrenzen",
      raise: "Erhöhen und weitermachen",
    },
  },
});

const word = (key: ToolWord) => msg(exampleCopy, key);
type Worded =
  | "slideRead"
  | "slideEdit"
  | "slideSuggest"
  | "bookRead"
  | "bookEdit"
  | "bookSuggest"
  | "read"
  | "edit"
  | "suggest"
  | "source"
  | "start";
type ToolWord = `${Worded}${"" | "Ask" | "Now" | "Done"}` | FieldWord;
type FieldWord =
  | "sendTo"
  | "sendReport"
  | "sendVersion"
  | "sendDraft"
  | "startTitle"
  | "startRequest";

/** Every place a change touches, with the old words before the new ones. */
function places(input: unknown): ToolFact[] {
  const { changes = [] } = ChangesSchema.safeParse(input).data ?? {};
  return changes.flatMap(({ title, edits = [], add = [] }) => {
    const fact = { field: "changes", label: { data: title } };
    return [
      ...edits.map(({ before, after }) => ({
        ...fact,
        value: { data: after },
        ...(before && { was: { data: before } }),
      })),
      ...add.map((block) => ({
        ...fact,
        value: {
          data:
            block.kind === "table" ? block.rows.map((row) => row.join(" ")).join("\n") : block.text,
        },
      })),
    ];
  });
}
/** The job that a new task gets. */
function job(input: unknown): ToolFact[] {
  const { title, request } = StartSchema.safeParse(input).data ?? {};
  if (title === undefined || request === undefined) return [];
  return [
    { field: "title", label: word("startTitle"), value: { data: title } },
    { field: "request", label: word("startRequest"), value: { data: request } },
  ];
}
/** The question refers to the version that goes out. An older copy stays pinned while the author types. */
export function sendFacts(state: DocumentState, version: string): ToolFact[] {
  const facts: ToolFact[] = [];
  const without = msg(exampleCopy, "sendWithout");
  const saved = version === DRAFT ? undefined : savedRevisions(state)[Number(version) - 1];
  if (saved) {
    const current = draftRevision(state);
    if (current?.id !== saved.id)
      facts.push({
        label: without,
        value: msg(
          exampleCopy,
          current && current.generation < saved.generation ? "otherDraft" : "newerDraft",
        ),
      });
  }
  const sent = version === DRAFT ? state.draft : saved?.report;
  if (sent) {
    const { total, sentences } = discrepancies(sent);
    const label = msg(exampleCopy, "differs");
    if (total) facts.push({ label, value: msg(exampleCopy, "total") });
    for (const text of sentences) facts.push({ label, value: { data: text } });
  }
  const { pending } = documentStatus(state);
  if (pending)
    facts.push({ label: without, value: msg(reportCopy, "suggestionCount", { n: pending }) });
  return facts;
}
/** The words for the assistant's tools, in the reader's language. */
function format(
  tool: string,
  key: Worded,
  family: ToolFormat["family"] = "mcp",
  facts: (input: unknown) => ToolFact[] = places,
): ToolFormat {
  return {
    name: "mcp__report__" + tool,
    server: "report",
    family,
    describe: (input) => ({
      activity: word(key),
      permission: word(`${key}Ask`),
      running: word(`${key}Now`),
      outcome: word(`${key}Done`),
      facts: facts(input),
    }),
  };
}
export const toolFormats: readonly ToolFormat[] = [
  format(slideTools.read, "slideRead", "read"),
  format(slideTools.edit, "slideEdit"),
  format(slideTools.suggest, "slideSuggest"),
  format(workbookTools.read, "bookRead", "read"),
  format(workbookTools.edit, "bookEdit"),
  format(workbookTools.suggest, "bookSuggest"),
  format("read_report", "read", "read"),
  format("read_source", "source", "read"),
  format("start_task", "start", "mcp", job),
  format("edit_report", "edit"),
  format("suggest_changes", "suggest"),
  toolFormat({
    name: SEND_TOOL,
    server: "report",
    family: "mcp",
    fields: {
      to: (to) => to.length < 80,
      report: () => true,
      version: (version) => VERSION.test(version),
    },
    heldBack(answer) {
      const reason =
        answer === WAITS
          ? "heldMessage"
          : answer === MOVED
            ? "heldMoved"
            : answer === UNSAVED
              ? "sendUnsaved"
              : undefined;
      return reason && { word: msg(exampleCopy, "sendHeld"), reason: msg(exampleCopy, reason) };
    },
    phrase: ({ to, report, version }) => ({
      activity: msg(exampleCopy, "send", { to }),
      permission: msg(exampleCopy, "sendAsk", { to }),
      running: msg(exampleCopy, "sendNow", { to }),
      outcome: msg(exampleCopy, "sendDone", { to }),
      facts: [
        { field: "to", label: word("sendTo"), value: { data: addressed(to) } },
        { field: "report", label: word("sendReport"), value: { data: report } },
        {
          field: "version",
          label: word("sendVersion"),
          value: version === DRAFT ? word("sendDraft") : versionName(Number(version)),
        },
      ],
    }),
  }),
];
