import { strToU8, zipSync } from "fflate";

const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const packaging = "http://schemas.openxmlformats.org/package/2006";
export const relationships: string =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export function escapeText(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\r", "&#13;");
}

interface Part {
  path: string;
  type: string;
  content: string;
  links?: Record<string, string>;
}

/** Relationships and part paths are fixed by the writer. No external targets or document properties. */
export function officeFile(main: Part, ...parts: Part[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  function write(path: string, content: string) {
    files[path] = strToU8(xml + content);
  }
  function link(path: string, links: Record<string, string>) {
    const slash = path.lastIndexOf("/") + 1;
    const entries = Object.entries(links).map(
      ([type, target]) =>
        `<Relationship Id="${type}" Type="${relationships}/${type}" Target="${target}"/>`,
    );
    write(
      path.slice(0, slash) + "_rels/" + path.slice(slash) + ".rels",
      `<Relationships xmlns="${packaging}/relationships">${entries.join("")}</Relationships>`,
    );
  }
  link("", { officeDocument: main.path });
  const types = [main, ...parts].map(({ path, type, content, links }) => {
    write(path, content);
    if (links) link(path, links);
    return `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`;
  });
  write(
    "[Content_Types].xml",
    `<Types xmlns="${packaging}/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    ${types.join("")}</Types>`,
  );
  // A fixed DOS timestamp also keeps the author's local time out of the archive.
  return zipSync(files, { mtime: new Date(2000, 0, 1) });
}
