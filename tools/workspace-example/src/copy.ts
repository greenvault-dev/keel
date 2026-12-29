import { type ToolFact, type ToolFormat, toolFormat } from "@keel-kit/chat-state";
import { type CopyNamespace, defineCopy, msg } from "@keel-kit/copy";
import { versionName } from "@keel-kit/report-ui/commands";
import { addressed } from "./people.ts";
import { ChangesSchema, DRAFT, VERSION } from "./tools.ts";

const messages = {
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
} as const;
export const exampleCopy: CopyNamespace<"reportExample", typeof messages> = defineCopy({
  id: "reportExample",
  baseLocale: "en",
  messages,
  translations: {
    de: {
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
    },
  },
});

const word = (key: ToolWord) => msg(exampleCopy, key);
type ToolWord = `${"read" | "edit" | "suggest"}${"" | "Ask" | "Now" | "Done"}` | SendWord;
type SendWord = "sendTo" | "sendReport" | "sendVersion" | "sendDraft";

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
/** The words for the assistant's tools, in the reader's language. */
function format(
  tool: string,
  key: "read" | "edit" | "suggest",
  family: ToolFormat["family"] = "mcp",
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
      facts: places(input),
    }),
  };
}
export const toolFormats: readonly ToolFormat[] = [
  format("read_report", "read", "read"),
  format("edit_report", "edit"),
  format("suggest_changes", "suggest"),
  toolFormat({
    name: "mcp__report__send_report",
    server: "report",
    family: "mcp",
    fields: {
      to: (to) => to.length < 80,
      report: () => true,
      version: (version) => VERSION.test(version),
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
