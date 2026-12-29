// The few words a renderer shows on its own: the close button, the composer's buttons and the commands every
// text field offers. An app registers uiCopy with its CopyProvider and can replace any word with a pack.

import { type CopyNamespace, defineCopy, type MessageRef, msg } from "@keel-kit/copy";

const messages = {
  more: "More actions",
  close: "Close",
  dismiss: "Dismiss",
  attach: "Attach",
  send: "Send",
  queue: "Queue",
  stop: "Stop",
  cut: "Cut",
  copy: "Copy",
  paste: "Paste",
  selectAll: "Select all",
  undo: "Undo",
  redo: "Redo",
  openLink: "Open link in new tab",
  copyLink: "Copy link",
  copied: "Copied",
  openImage: "Open image in new tab",
  saveImage: "Save image",
  browserMenu: "Browser menu",
  armed: "Right-click here again for the browser menu. Escape cancels.",
  denied:
    "Clipboard unavailable. Use a keyboard shortcut or Shift + right-click for the browser menu.",
  notCopied: "Could not copy. The browser blocks access to the clipboard.",
  changed: "The selection changed. Select the text again.",
  limit: "At most {n} characters",
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  rightClick: "right-click",
} as const;

export const uiCopy: CopyNamespace<"ui", typeof messages> = defineCopy({
  id: "ui",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      more: "Weitere Aktionen",
      close: "Schließen",
      dismiss: "Ausblenden",
      attach: "Anhängen",
      send: "Senden",
      queue: "Einreihen",
      stop: "Stoppen",
      cut: "Ausschneiden",
      copy: "Kopieren",
      paste: "Einfügen",
      selectAll: "Alles auswählen",
      undo: "Rückgängig",
      redo: "Wiederholen",
      openLink: "Link in neuem Tab öffnen",
      copyLink: "Link kopieren",
      copied: "Kopiert",
      openImage: "Bild in neuem Tab öffnen",
      saveImage: "Bild speichern",
      browserMenu: "Browsermenü",
      armed: "Für das Browsermenü hier erneut rechtsklicken. Escape bricht ab.",
      denied:
        "Zwischenablage nicht verfügbar. Verwende ein Tastenkürzel oder Umschalt + Rechtsklick für das Browsermenü.",
      notCopied: "Kopieren nicht möglich. Der Browser sperrt die Zwischenablage.",
      changed: "Die Auswahl hat sich geändert. Wähle den Text erneut aus.",
      limit: "Höchstens {n} Zeichen",
      ctrl: "Strg",
      alt: "Alt",
      shift: "Umschalt",
      rightClick: "Rechtsklick",
    },
  },
});

/** The words that stand on their own. `limit` takes the number of characters as `n`. */
export type UiWord = Exclude<keyof typeof messages, "limit">;

/** One of these words as a label. */
export function uiWord(key: UiWord): MessageRef {
  return msg(uiCopy, key);
}
