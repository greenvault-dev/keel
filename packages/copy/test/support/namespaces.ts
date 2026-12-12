// Fixture namespaces for copy's own tests: one with every message kind, one with content. Written the
// way a package compiled with isolatedDeclarations writes them: the catalog as a const object, the
// namespace annotated with its type.
import {
  type CopyNamespace,
  defineCopy,
  type TranslationPack,
  translate,
} from "../../src/index.ts";

const filesMessages = {
  title: "Files",
  greeting: "Hello, {name}",
  count: { plural: "count", forms: { one: "{count} file", other: "{count} files" } },
  kind: {
    select: "kind",
    cases: { file: "A file named {name}", folder: "A folder named {name}" },
  },
  terms: { rich: "Read the <link>terms</link> before {action}." },
} as const;

export const filesCopy: CopyNamespace<"files", typeof filesMessages, never> = defineCopy({
  id: "files",
  baseLocale: "en",
  messages: filesMessages,
  translations: {
    de: {
      title: "Dateien",
      greeting: "Hallo, {name}",
      count: { plural: "count", forms: { one: "{count} Datei", other: "{count} Dateien" } },
      kind: {
        select: "kind",
        cases: { file: "Eine Datei namens {name}", folder: "Ein Ordner namens {name}" },
      },
      terms: { rich: "Lies die <link>Bedingungen</link> vor {action}." },
    },
  },
});

export interface StatusContent {
  readonly nav: readonly { readonly label: string; readonly href: string }[];
  readonly footer: { readonly note: string };
}

const statusMessages = { working: "Working", idle: "Idle" } as const;

const statusContent: Readonly<Record<string, StatusContent>> = {
  en: { nav: [{ label: "Home", href: "/" }], footer: { note: "Made with care" } },
  de: { nav: [{ label: "Start", href: "/" }], footer: { note: "Mit Sorgfalt gemacht" } },
};

export const statusCopy: CopyNamespace<"status", typeof statusMessages, StatusContent> = defineCopy(
  {
    id: "status",
    baseLocale: "en",
    messages: statusMessages,
    translations: { de: { working: "Arbeitet", idle: "Bereit" } },
    content: statusContent,
  },
);

export const filesEs: TranslationPack<"files"> = translate(filesCopy, "es", {
  title: "Archivos",
  greeting: "Hola, {name}",
  count: {
    plural: "count",
    forms: { one: "{count} archivo", many: "{count} de archivos", other: "{count} archivos" },
  },
  kind: {
    select: "kind",
    cases: { file: "Un archivo llamado {name}", folder: "Una carpeta llamada {name}" },
  },
  terms: { rich: "Lee los <link>términos</link> antes de {action}." },
});

export const statusEs: TranslationPack<"status"> = translate(
  statusCopy,
  "es",
  { working: "Trabajando", idle: "Listo" },
  { nav: [{ label: "Inicio", href: "/" }], footer: { note: "Hecho con cuidado" } },
);
