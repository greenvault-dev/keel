import {
  type ArgsTuple,
  type CopyNamespace,
  defineCopy,
  type MessageRef,
  msg,
} from "@keel-kit/copy";

const messages = {
  workspace: "Workspace",
  tasks: "Tasks",
  library: "Saved documents",
  chat: "Chat",
  report: "Report",
  newTask: "New task",
  name: "Task name",
  create: "Start task",
  close: "Close",
  retry: "Retry",
  unavailable: "This document is unavailable. Choose a task or another document.",
  noChat: "Conversation unavailable. Your document is still here.",
  loading: "Opening…",
  origin: "Original request",
  return: "Return to report",
  absent: "This request is unavailable. The report remains accessible.",
  outputTitle: "{title}",
  output: "{title} · Revision {revision}",
  proposal: "See proposed changes to {title}",
  setup: "Workspace options",
  createFailed: "The task could not be created.",
  reopen: "Open chat",
  hide: "Hide chat",
} as const;
export const workspaceCopy: CopyNamespace<"workspace", typeof messages> = defineCopy({
  id: "workspace",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      workspace: "Arbeitsbereich",
      tasks: "Aufgaben",
      library: "Gespeicherte Dokumente",
      chat: "Chat",
      report: "Bericht",
      newTask: "Neue Aufgabe",
      name: "Aufgabenname",
      create: "Aufgabe starten",
      close: "Schließen",
      retry: "Erneut versuchen",
      unavailable: "Dokument nicht verfügbar. Wähle eine Aufgabe oder ein anderes Dokument.",
      noChat: "Unterhaltung nicht verfügbar. Dein Dokument bleibt geöffnet.",
      loading: "Wird geöffnet…",
      origin: "Ursprüngliche Anfrage",
      return: "Zurück zum Bericht",
      absent: "Anfrage nicht verfügbar. Der Bericht bleibt zugänglich.",
      outputTitle: "{title}",
      output: "{title} · Version {revision}",
      proposal: "Änderungsvorschläge für {title} anzeigen",
      setup: "Optionen für den Arbeitsbereich",
      createFailed: "Aufgabe konnte nicht angelegt werden.",
      reopen: "Chat öffnen",
      hide: "Chat ausblenden",
    },
  },
});
export function word<K extends keyof typeof messages>(
  key: K,
  ...args: ArgsTuple<(typeof messages)[K]>
): MessageRef {
  return msg(workspaceCopy, key, ...args);
}
