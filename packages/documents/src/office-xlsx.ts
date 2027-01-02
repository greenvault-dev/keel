import { officeIssue, seriesRange } from "./office-limits.ts";
import { escapeText, officeFile, relationships } from "./office-package.ts";
import { calculateWorkbook, makeWorkbook, type Workbook, type WorkbookCell } from "./workbook.ts";

const sheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const graphics = "http://schemas.openxmlformats.org/drawingml/2006";
const sheetName = "Sheet1";
const styles = `<styleSheet xmlns="${sheet}">
  <fonts count="1"><font><sz val="11"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
  <borders count="1"><border/></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function entry(cell: WorkbookCell) {
  const { address, input, value, format } = cell;
  const style = format === "percent" ? ' s="1"' : "";
  if (value === null) return `<c r="${address}"${style}/>`;
  if (typeof value === "string") {
    // Protect literal strings resembling SpreadsheetML's escaped Unicode sequences.
    const text = escapeText(value.replace(/_(?=x[\da-f]{4}_)/gi, "_x005F_"));
    return `<c r="${address}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
  }
  const formula = input.startsWith("=")
    ? `<f>${escapeText(input.slice(1).replace(/\s/g, "").toUpperCase())}</f>`
    : "";
  return `<c r="${address}"${style}>${formula}<v>${value}</v></c>`;
}

function drawing(row: number) {
  return `<xdr:wsDr xmlns:xdr="${graphics}/spreadsheetDrawing" xmlns:a="${graphics}/main" xmlns:r="${relationships}">
    <xdr:oneCellAnchor>
      <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
      <xdr:ext cx="5400000" cy="2880000"/>
      <xdr:graphicFrame macro="">
        <xdr:nvGraphicFramePr><xdr:cNvPr id="1" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
        <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
        <a:graphic><a:graphicData uri="${graphics}/chart"><c:chart xmlns:c="${graphics}/chart" r:id="chart"/></a:graphicData></a:graphic>
      </xdr:graphicFrame>
      <xdr:clientData/>
    </xdr:oneCellAnchor>
  </xdr:wsDr>`;
}

const point = (index: number, value: string) =>
  `<c:pt idx="${index}"><c:v>${escapeText(value)}</c:v></c:pt>`;

function chartXml(book: Workbook) {
  const { chart, layout } = book;
  if (!chart || !layout.chart) throw new RangeError("chart");
  const labels = chart.points.map(({ label }, i) => point(i, label)).join("");
  const values = chart.points.map(({ value }, i) => point(i, String(value))).join("");
  const count = `<c:ptCount val="${chart.points.length}"/>`;
  const ref = (range: string) => `<c:f>${sheetName}!${seriesRange(book, range)}</c:f>`;
  return `<c:chartSpace xmlns:c="${graphics}/chart" xmlns:a="${graphics}/main">
    <c:chart>
      <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeText(chart.title)}</a:t></a:r></a:p></c:rich></c:tx></c:title>
      <c:plotArea>
        <c:layout/>
        <c:barChart>
          <c:barDir val="col"/><c:grouping val="clustered"/>
          <c:ser>
            <c:idx val="0"/><c:order val="0"/>
            <c:cat><c:strRef>${ref(layout.chart.labels)}<c:strCache>${count}${labels}</c:strCache></c:strRef></c:cat>
            <c:val><c:numRef>${ref(layout.chart.values)}<c:numCache><c:formatCode>General</c:formatCode>${count}${values}</c:numCache></c:numRef></c:val>
          </c:ser>
          <c:dLbls><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>
          <c:axId val="1"/><c:axId val="2"/>
        </c:barChart>
        <c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:crossAx val="2"/></c:catAx>
        <c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:majorGridlines/><c:crossAx val="1"/></c:valAx>
      </c:plotArea>
    </c:chart>
  </c:chartSpace>`;
}

function requiredCell(book: Workbook, address: string) {
  const cell = book.cells.get(address);
  if (!cell) throw new RangeError("cell");
  return cell;
}

/** Rebuild through the formula grammar so a tampered cache cannot inject a new formula or chart point. */
export function writeXlsx(book: Workbook): Uint8Array {
  const rows = book.rows.map((row) => row.map((id) => requiredCell(book, id).input));
  const checked = calculateWorkbook(makeWorkbook(rows, book.layout));
  if (!checked) throw new RangeError("sheet");
  const issue = officeIssue(checked);
  if (issue) throw new RangeError(issue);
  const data = checked.rows.map((row, i) => {
    const cells = row.map((id) => entry(requiredCell(checked, id)));
    return `<row r="${i + 1}">${cells.join("")}</row>`;
  });
  const chart = checked.chart
    ? [
        {
          path: "xl/drawings/drawing1.xml",
          type: "drawing",
          content: drawing(rows.length + 1),
          links: { chart: "../charts/chart1.xml" },
        },
        { path: "xl/charts/chart1.xml", type: "drawingml.chart", content: chartXml(checked) },
      ]
    : [];
  return officeFile(
    {
      path: "xl/workbook.xml",
      type: "spreadsheetml.sheet.main",
      content: `<workbook xmlns="${sheet}" xmlns:r="${relationships}"><sheets>
      <sheet name="${sheetName}" sheetId="1" r:id="worksheet"/></sheets><calcPr calcMode="auto" fullCalcOnLoad="1"/></workbook>`,
      links: { worksheet: "worksheets/sheet1.xml", styles: "styles.xml" },
    },
    { path: "xl/styles.xml", type: "spreadsheetml.styles", content: styles },
    {
      path: "xl/worksheets/sheet1.xml",
      type: "spreadsheetml.worksheet",
      content: `<worksheet xmlns="${sheet}" xmlns:r="${relationships}">
      <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
      <sheetFormatPr defaultColWidth="16" defaultRowHeight="15"/>
      <sheetData>${data.join("")}</sheetData>
      <pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>
      ${checked.chart ? '<drawing r:id="drawing"/>' : ""}
    </worksheet>`,
      ...(checked.chart && { links: { drawing: "../drawings/drawing1.xml" } }),
    },
    ...chart,
  );
}
