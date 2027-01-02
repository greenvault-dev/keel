import { type CopyNamespace, defineCopy } from "@keel-kit/copy";

const messages = {
  columns: "Overview",
  bars: "Comparison",
  capacity: "Capacity",
  question: "Discussion",
  title: "Edit title",
  body: "Edit takeaway",
  graphic: "Graphic. Use the arrow keys to move it and plus or minus to resize.",
  ArrowLeft: "Move graphic left",
  ArrowRight: "Move graphic right",
  ArrowUp: "Move graphic up",
  ArrowDown: "Move graphic down",
  shrink: "Shrink graphic",
  enlarge: "Enlarge graphic",
} as const;

export const slideArtCopy: CopyNamespace<"slide-art", typeof messages> = defineCopy({
  id: "slide-art",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      columns: "Überblick",
      bars: "Vergleich",
      capacity: "Kapazität",
      question: "Diskussion",
      title: "Titel bearbeiten",
      body: "Kernaussage bearbeiten",
      graphic: "Grafik. Mit den Pfeiltasten verschieben, mit Plus und Minus die Größe ändern.",
      ArrowLeft: "Grafik nach links verschieben",
      ArrowRight: "Grafik nach rechts verschieben",
      ArrowUp: "Grafik nach oben verschieben",
      ArrowDown: "Grafik nach unten verschieben",
      shrink: "Grafik verkleinern",
      enlarge: "Grafik vergrößern",
    },
  },
});
