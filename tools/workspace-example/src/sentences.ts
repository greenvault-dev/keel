// Everything the assistant says, in both languages. A request is answered in its own language. What the assistant
// calculates into a report stays English, like the example reports. A note has the words of the request.
import { systemClock } from "@keel-kit/base";
import {
  type ArgsTuple,
  type CopyNamespace,
  createCopyRuntime,
  createFormatter,
  defineCopy,
  msg,
} from "@keel-kit/copy";
import { type WorkbookCell, workbookNumbers } from "@keel-kit/documents";
import { reportCopy, versionName, workbookCopy } from "@keel-kit/report-ui/commands";
import type { Language } from "./request.ts";

const messages = {
  help: "I’m an example assistant and know only a few requests: “Blue made 165, not 150”, “Suggest Gold 160”, “Correct the report”, “Add a source note: counter of line 3”, “Send it to Mira”, “Who led the shift?” and “Check the figures against the team logs in the background, then send the report to Mira”",
  slideHelp:
    "Select a slide and try “Set title to Next steps”, “Suggest body: Open for discussion” or “Make this a question”. I can only read the selected slide’s public content.",
  slideChanged: "I updated the selected slide.",
  slideOffered: "I left a suggestion on the selected slide for you to review.",
  slideKept: "I left the slide unchanged.",
  workbookHelp:
    "Try “Explain E5”, “Explain this selection”, “Set C4 to 145”, “Set E5 to =D5/B5” or “Suggest C2:C4 to 125, 150, 145”.",
  cellsOffered: "I left {range} as a suggestion. The workbook stays as it is until you accept it.",
  cellsChanged: "I updated {range}.",
  cellsTotal: "The total in {address} is now {value}.",
  cellsKept: "I left the workbook unchanged.",
  cellsInvalid: "Check the range and give one number or formula per cell.",
  cellsError: "I left the workbook unchanged. {address} · {reason}",
  cellsInputs: "Inputs: {inputs}.",
  cellsRounded: "Shown as {display}.",
  // Titles of changes
  figures: "Update the figures",
  ranking: "Name the leader",
  usage: "Update utilization",
  recommendation: "Adjust the reserve",
  draft: "Write a first draft",
  sourceNote: "Add a source note",
  note: "Add a note",
  // Parts of an answer
  set: "{name} to {value}",
  total: "the total",
  sentences: { plural: "n", forms: { one: "one sentence", other: "{n} sentences" } },
  // What was done
  changed: "I changed {what}.",
  changedToo: "I changed {what} and brought {rest} in line.",
  aligned: "I brought {rest} in line with the table.",
  teams: {
    plural: "n",
    forms: {
      one: "That made {total} units in total, with {names} ahead at {most}.",
      other: "That made {total} units in total, with {names} level at {most} each.",
    },
  },
  output: "That made {total} units, {share}% of the plan.",
  over: "That is {over} more than the plan of {plan}.",
  missing: "I found no clear figure for {names} and left that as it was.",
  suggested: "I suggested changes: {what}. The report stays as it is until you accept them.",
  offered: "It waits as a suggestion. The report stays as it is until you accept it.",
  waiting:
    "You were writing in the same place, so your words stay and mine wait as a suggestion: {titles}.",
  moved: "The table changed while I was working. Say “Correct the report” to bring it in line.",
  drafted: "I wrote a first draft with a table and what follows from it.",
  examples: "The figures are examples. Tell me yours, such as “Blue made 165”.",
  noted: "I added the note at the end.",
  source: "Source: {text}",
  later: "Nothing is sent yet. Read it first, then ask me again.",
  noteLater: "I added no note yet. Ask me for it in a message of its own.",
  absent: "There is no “{name}” in this report, so I left that out.",
  leftOut: "I found no clear figure for {names} and left that out.",
  beyond: "The rest of your message is more than I can do.",
  unanswered: "I can’t answer your question, because I only know the figures of this report.",
  quote: "“{text}”",
  yours: {
    plural: "n",
    forms: {
      one: "I can’t judge the sentence {sentences}. Please check it.",
      other: "I can’t judge the sentences {sentences}. Please check them.",
    },
  },
  // What was not done
  matching: "Everything I can check fits the table already, so I changed nothing.",
  written: "There is text in the report already. I can correct a figure or add a note.",
  nothing: "There is nothing to correct yet.",
  empty: "The report is empty so far.",
  mayDraft: "Shall I write a first draft?",
  which: "Which figure do you mean? I can change {names}, for example “{example} is 165”.",
  figure:
    "Which figure is right for {name}? Write it as one whole number, for example “{name} is 160”.",
  unknown: "There is no “{name}” in this report. I can change {names}.",
  sum: "The total is the sum of the teams. Tell me which team changed, for example “Blue is 165”.",
  unreadable:
    "I can’t calculate with “{text}” in the row “{name}”. Write a whole number there first.",
  noTable: "I find no table with figures in this report, so I can’t correct any.",
  kept: "The report stays as it is.",
  held: "The report stays with you.",
  failed: "That did not work, and I changed nothing. Try it again.",
  closed: "I can’t read the report right now.",
  // Sending
  whichSource: "Which source should the note name? For example “Counter of line 3”.",
  whichNote: "What should the note say?",
  stranger: "I don’t know who “{to}” is.",
  recipient: "Who should get the report? I know Mira and Noor, or give me an address.",
  unfit: "The table gives something else for {rest}.",
  unfitNow:
    "The table changed meanwhile, and now the total or a sentence does not fit it. Nothing was sent.",
  mayFix: "Shall I correct the report first, or send it as it is?",
  noApproval: "This report has no approved revision. Nothing was sent.",
  noRevision: "There is no {version} of this report. The newest one is {newest}.",
  sent: "{to} has {version}.",
  sentEarlier: "{to} has {version}, without what I changed after that.",
  example: "This is an example, so nothing left your computer.",
  sendAgain: "Ask me to send the report again if it should go out as it is now.",
  got: "{to} got {version}",
  gotAll: "In this chat {list}.",
  gotNone: "I have sent no report in this chat.",
  // A longer job
  jobTitle: "Check team logs",
  sendTo: "Send the report to {to}.",
  handedOver: "I’m checking them in a separate task. You can go on here.",
  notStarted: "I could not start a task for that. Try it again.",
  stepLogs: "Reading the team logs",
  stepFigures: "Correcting the figures",
  stepSummary: "Updating the summary",
  stepSend: "Sending it to {to}",
  logsMatch: "The figures match the team logs, so I changed nothing.",
  unchanged: "I changed nothing.",
  unlike: "Your {value} for {name} differs from the logs, which say {log}.",
  noAccess: "I may not read the team logs here, so I changed nothing.",
  noLog: "I found no log for {names} and left that as it was.",
  jobWaits: "I kept your version. Please review: {titles}.",
  sendAfter: "I have not sent the report. Decide on the suggestions first, then ask me to send it.",
  notSent: "I did not send the report.",
  stuck: "One step failed several times, so I stopped there.",
  enough: "I stopped there. What I had changed is still in the report.",
  stopped: "I stopped there.",
  takes: "Got it: {what}. I use that from here on.",
  goesTo: "Got it, it goes to {to}.",
  goesOn: "Got it. I’m going on.",
  keepsBack: "Got it, I won’t send it.",
  oneAtATime: "I can’t do that while I work on this. Ask me again afterwards.",
  resume: "Say “Continue” and I go on with the check against the team logs.",
  // Questions
  leader: {
    plural: "n",
    forms: { one: "{names} leads with {most} units.", other: "{names} are level at {most} units." },
  },
  noTeams: "This report has no figures per team.",
  sumIs: "The total is {total} units, {share}% of the plan of {plan}.",
  reserve: "{reserve} units of the plan of {plan} are left.",
  noReserve: "Nothing is left: {total} units were made against a plan of {plan}.",
  stands: "{name} is at {value} units.",
  fits: "Yes, the figures and the sentences about them fit the table. The total is {total} units.",
  fitsPartly: "What I can check fits the table, with a total of {total} units.",
  differs: "Not quite: I would change {rest}. Say “Correct the report” and I do it.",
} as const;
type Messages = typeof messages;
export const assistantCopy: CopyNamespace<"exampleAssistant", Messages> = defineCopy({
  id: "exampleAssistant",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      help: "Ich bin ein Beispiel-Assistent und kenne nur wenige Bitten: „Blau hat 165, nicht 150“, „Schlage Gold 160 vor“, „Korrigiere den Bericht“, „Ergänze eine Quellenangabe: Zähler der Linie 3“, „Sende ihn an Mira“, „Wer liegt vorn?“ und „Prüfe die Zahlen im Hintergrund anhand der Teamprotokolle und sende den Bericht dann an Mira“",
      slideHelp:
        "Wähle eine Folie und versuche „Setze Titel auf Nächste Schritte“, „Vorschlag für Text: Offene Fragen“ oder „Mach daraus eine Frage“. Ich sehe nur die öffentlichen Inhalte der ausgewählten Folie.",
      slideChanged: "Ich habe die ausgewählte Folie geändert.",
      slideOffered: "Ich habe einen Vorschlag für die ausgewählte Folie hinterlegt.",
      slideKept: "Ich habe die Folie unverändert gelassen.",
      workbookHelp:
        "Zum Beispiel „Erkläre E5“, „Erkläre die Auswahl“, „Setze C4 auf 145“, „Setze E5 auf =D5/B5“ oder „Schlage C2:C4 mit 125, 150, 145 vor“.",
      cellsOffered:
        "Mein Vorschlag für {range} wartet auf dich. Die Arbeitsmappe bleibt unverändert, bis du ihn annimmst.",
      cellsChanged: "Ich habe {range} geändert.",
      cellsTotal: "Die Summe in {address} ist jetzt {value}.",
      cellsKept: "Die Arbeitsmappe ist unverändert.",
      cellsInvalid: "Prüfe den Bereich und nenne für jede Zelle eine Zahl oder Formel.",
      cellsError: "Die Arbeitsmappe ist unverändert. {address} · {reason}",
      cellsInputs: "Eingaben: {inputs}.",
      cellsRounded: "Angezeigt als {display}.",
      figures: "Zahlen anpassen",
      ranking: "Führendes Team nennen",
      usage: "Auslastung anpassen",
      recommendation: "Reserve anpassen",
      draft: "Ersten Entwurf schreiben",
      sourceNote: "Quellenangabe ergänzen",
      note: "Notiz ergänzen",
      set: "{name} auf {value}",
      total: "die Summe",
      sentences: { plural: "n", forms: { one: "einen Satz", other: "{n} Sätze" } },
      changed: "Ich habe {what} geändert.",
      changedToo: "Ich habe {what} geändert und dazu {rest} angepasst.",
      aligned: "Ich habe {rest} an die Tabelle angepasst.",
      teams: {
        plural: "n",
        forms: {
          one: "Damit waren es zusammen {total} Einheiten, vorn lag {names} mit {most}.",
          other:
            "Damit waren es zusammen {total} Einheiten, gleichauf lagen {names} mit je {most}.",
        },
      },
      output: "Damit waren es {total} Einheiten, {share} % des Plans.",
      over: "Das sind {over} mehr als der Plan von {plan}.",
      missing: "Zu {names} habe ich keine klare Zahl gefunden und dort nichts geändert.",
      suggested:
        "Ich habe Änderungen vorgeschlagen: {what}. Der Bericht bleibt, wie er ist, bis du sie annimmst.",
      offered: "Das wartet als Vorschlag. Der Bericht bleibt, wie er ist, bis du es annimmst.",
      waiting:
        "Du hast an derselben Stelle geschrieben. Deine Worte bleiben, meine warten als Vorschlag: {titles}.",
      moved:
        "Die Tabelle hat sich währenddessen geändert. Sag „Korrigiere den Bericht“, dann passe ich ihn an.",
      drafted:
        "Ich habe einen ersten Entwurf geschrieben, mit einer Tabelle und dem, was daraus folgt.",
      examples: "Die Zahlen sind Beispiele. Nenne mir deine, etwa „Blau hat 165“.",
      noted: "Ich habe die Notiz am Ende ergänzt.",
      source: "Quelle: {text}",
      later: "Gesendet ist noch nichts. Lies den Bericht und bitte mich dann noch einmal.",
      noteLater: "Die Notiz fehlt noch. Bitte mich in einer eigenen Nachricht darum.",
      absent: "„{name}“ gibt es in diesem Bericht nicht, das habe ich weggelassen.",
      leftOut: "Zu {names} habe ich keine klare Zahl gefunden und das weggelassen.",
      beyond: "Der Rest deiner Nachricht ist mehr, als ich kann.",
      unanswered:
        "Deine Frage kann ich nicht beantworten, ich kenne nur die Zahlen dieses Berichts.",
      quote: "„{text}“",
      yours: {
        plural: "n",
        forms: {
          one: "Den Satz {sentences} kann ich nicht beurteilen. Bitte prüfe ihn.",
          other: "Die Sätze {sentences} kann ich nicht beurteilen. Bitte prüfe sie.",
        },
      },
      matching: "Alles, was ich prüfen kann, passt schon zur Tabelle. Ich habe nichts geändert.",
      written:
        "Im Bericht steht schon etwas. Ich kann eine Zahl korrigieren oder eine Notiz ergänzen.",
      nothing: "Es gibt noch nichts zu korrigieren.",
      empty: "Der Bericht ist noch leer.",
      mayDraft: "Soll ich einen ersten Entwurf schreiben?",
      which: "Welche Zahl meinst du? Ich kann {names} ändern, zum Beispiel „{example} ist 165“.",
      figure:
        "Welche Zahl stimmt für {name}? Schreibe sie als eine ganze Zahl, zum Beispiel „{name} ist 160“.",
      unknown: "„{name}“ gibt es in diesem Bericht nicht. Ich kann {names} ändern.",
      sum: "Die Summe ergibt sich aus den Teams. Nenne mir das Team, zum Beispiel „Blau ist 165“.",
      unreadable:
        "Mit „{text}“ in der Zeile „{name}“ kann ich nicht rechnen. Schreibe dort zuerst eine ganze Zahl.",
      noTable:
        "Ich finde in diesem Bericht keine Tabelle mit Zahlen und kann deshalb keine korrigieren.",
      kept: "Der Bericht bleibt, wie er ist.",
      held: "Der Bericht bleibt bei dir.",
      failed: "Das hat nicht geklappt, ich habe nichts geändert. Versuche es noch einmal.",
      closed: "Ich kann den Bericht gerade nicht lesen.",
      whichSource: "Welche Quelle soll in der Notiz stehen? Zum Beispiel „Zähler der Linie 3“.",
      whichNote: "Was soll in der Notiz stehen?",
      stranger: "Ich weiß nicht, wer „{to}“ ist.",
      recipient:
        "Wer soll den Bericht bekommen? Ich kenne Mira und Noor, oder nenne mir eine Adresse.",
      unfit: "Für {rest} ergibt die Tabelle etwas anderes.",
      unfitNow:
        "Die Tabelle hat sich währenddessen geändert, und die Summe oder ein Satz passt nicht mehr dazu. Gesendet ist nichts.",
      mayFix: "Soll ich den Bericht zuerst korrigieren oder ihn so senden?",
      noApproval: "Für diesen Bericht gibt es keine freigegebene Version. Gesendet ist nichts.",
      noRevision: "{version} gibt es von diesem Bericht nicht. Die neueste ist {newest}.",
      sent: "{version} ging an {to}.",
      sentEarlier: "{version} ging an {to}, noch ohne das, was ich danach geändert habe.",
      example: "Das ist ein Beispiel, gesendet wurde in Wirklichkeit nichts.",
      sendAgain:
        "Bitte mich noch einmal darum, wenn der Bericht im jetzigen Stand hinausgehen soll.",
      got: "{version} an {to}",
      gotAll: "In diesem Chat ging {list}.",
      gotNone: "Ich habe in diesem Chat noch keinen Bericht gesendet.",
      jobTitle: "Teamprotokolle prüfen",
      sendTo: "Sende den Bericht an {to}.",
      handedOver: "Ich prüfe sie in einer eigenen Aufgabe. Du kannst hier weitermachen.",
      notStarted: "Ich konnte dafür keine Aufgabe anlegen. Versuche es noch einmal.",
      stepLogs: "Teamprotokolle lesen",
      stepFigures: "Zahlen korrigieren",
      stepSummary: "Zusammenfassung anpassen",
      stepSend: "An {to} senden",
      logsMatch: "Die Zahlen stimmen mit den Teamprotokollen überein. Ich habe nichts geändert.",
      unchanged: "Ich habe nichts geändert.",
      unlike: "Deine {value} bei {name} weicht von den Protokollen ab, dort steht {log}.",
      noAccess: "Ich darf die Teamprotokolle hier nicht lesen. Ich habe nichts geändert.",
      noLog: "Zu {names} habe ich kein Protokoll gefunden und dort nichts geändert.",
      jobWaits: "Ich habe deine Fassung beibehalten. Bitte prüfe: {titles}.",
      sendAfter:
        "Den Bericht habe ich noch nicht gesendet. Entscheide zuerst über die Vorschläge, dann bitte mich noch einmal darum.",
      notSent: "Den Bericht habe ich nicht gesendet.",
      stuck: "Ein Schritt ist mehrmals fehlgeschlagen, deshalb habe ich dort aufgehört.",
      enough: "Ich habe dort aufgehört. Was ich geändert hatte, steht noch im Bericht.",
      stopped: "Ich habe dort aufgehört.",
      takes: "Verstanden: {what}. Damit rechne ich ab jetzt.",
      goesTo: "Verstanden, er geht an {to}.",
      goesOn: "Verstanden. Ich mache weiter.",
      keepsBack: "Verstanden, ich sende ihn nicht.",
      oneAtATime: "Das kann ich nicht nebenher. Bitte mich danach noch einmal.",
      resume: "Sag „Weiter“, dann mache ich mit dem Abgleich der Teamprotokolle weiter.",
      leader: {
        plural: "n",
        forms: {
          one: "{names} liegt mit {most} Einheiten vorn.",
          other: "{names} liegen mit je {most} Einheiten gleichauf.",
        },
      },
      noTeams: "In diesem Bericht stehen keine Zahlen je Team.",
      sumIs: "Zusammen sind es {total} Einheiten, {share} % des Plans von {plan}.",
      reserve: "Vom Plan von {plan} sind {reserve} Einheiten übrig.",
      noReserve: "Nichts ist übrig: {total} Einheiten bei einem Plan von {plan}.",
      stands: "{name} steht bei {value} Einheiten.",
      fits: "Ja, die Zahlen und die Sätze dazu passen zur Tabelle. Die Summe ist {total} Einheiten.",
      fitsPartly: "Was ich prüfen kann, passt zur Tabelle. Die Summe ist {total} Einheiten.",
      differs:
        "Nicht ganz: Ich würde {rest} anpassen. Sag „Korrigiere den Bericht“, dann mache ich das.",
    },
  },
});

export interface Voice {
  cell: (cell: WorkbookCell, precise?: boolean) => string;
  t: <K extends keyof Messages>(key: K, ...args: ArgsTuple<Messages[K]>) => string;
  /** “Revision 4”, by the name the report gives it. */
  revision: (n: number) => string;
  /** “3 suggestions are still open and not part of it.”, as the report says it before it is approved. */
  notIncluded: (n: number) => string;
  list: (items: readonly string[]) => string;
}
function voice(locale: Language): Voice {
  const made = createCopyRuntime({ namespaces: [assistantCopy, reportCopy, workbookCopy], locale });
  if (!made.ok) throw new Error(made.error.message);
  const copy = made.value.bind(assistantCopy);
  const words = createFormatter(locale, systemClock);
  const sheet = made.value.bind(workbookCopy);
  const format = workbookNumbers(locale);
  return {
    t: (key, ...args) => copy.t(key, ...args),
    cell: (cell, precise = true) =>
      cell.error
        ? sheet.t(cell.error)
        : cell.value === null
          ? sheet.t("empty")
          : format(cell, precise),
    revision: (n) => made.value.text(versionName(n)),
    notIncluded: (n) => made.value.text(msg(reportCopy, "approveSuggestions", { n })),
    list: (items) => words.list(items),
  };
}
export const voices: Readonly<Record<Language, Voice>> = { en: voice("en"), de: voice("de") };
