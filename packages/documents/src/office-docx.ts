import { textRuns } from "./content.ts";
import { officeIssue } from "./office-limits.ts";
import { escapeText, officeFile } from "./office-package.ts";
import { type Cell, type Report, ReportSchema, type TableBlock } from "./schema.ts";

const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const styles = `<w:styles xmlns:w="${word}">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/><w:pPr><w:spacing w:after="120"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>
    <w:qFormat/><w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
</w:styles>`;

function paragraph(cell: Cell, heading = false) {
  const style = heading ? '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' : "";
  const runs = textRuns(cell).map(({ text, marks }) => {
    const bold = marks.includes("strong") ? "<w:b/>" : "";
    const italic = marks.includes("em") ? "<w:i/>" : "";
    const content = text.split(/(\r\n?|\n|\t)/).map((chunk) => {
      if (!chunk) return "";
      if (chunk === "\t") return "<w:tab/>";
      if (chunk.startsWith("\n") || chunk.startsWith("\r")) return "<w:br/>";
      return `<w:t xml:space="preserve">${escapeText(chunk)}</w:t>`;
    });
    return `<w:r><w:rPr>${bold}${italic}</w:rPr>${content.join("")}</w:r>`;
  });
  return `<w:p>${style}${runs.join("")}</w:p>`;
}

function table(block: TableBlock) {
  const columns = block.rows[0]?.cells.map(() => "<w:gridCol/>").join("");
  const rows = block.rows.map((row) => {
    const cells = row.cells.map((cell) => `<w:tc>${paragraph(cell)}</w:tc>`);
    return `<w:tr>${cells.join("")}</w:tr>`;
  });
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map(
    (edge) => `<w:${edge} w:val="single" w:sz="4" w:color="auto"/>`,
  );
  return `<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="5000"/><w:tblBorders>${borders.join("")}</w:tblBorders></w:tblPr>
    <w:tblGrid>${columns}</w:tblGrid>${rows.join("")}</w:tbl>`;
}

/** Write the visible heading, paragraph and table content only. */
export function writeDocx(report: Report): Uint8Array {
  const checked = ReportSchema.parse(report);
  const issue = officeIssue(checked);
  if (issue) throw new RangeError(issue);
  const body = checked.blocks.map((block, index) => {
    if (block.kind !== "table") return paragraph(block, block.kind === "heading");
    // Adjacent tables would otherwise be combined by the destination editor.
    const separate = checked.blocks[index + 1]?.kind === "table";
    return table(block) + (separate ? "<w:p/>" : "");
  });
  return officeFile(
    {
      path: "word/document.xml",
      type: "wordprocessingml.document.main",
      content: `<w:document xmlns:w="${word}"><w:body>${body.join("")}</w:body></w:document>`,
      links: { styles: "styles.xml" },
    },
    { path: "word/styles.xml", type: "wordprocessingml.styles", content: styles },
  );
}
