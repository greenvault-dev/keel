import { ledger, paper } from "@keel-kit/theme/fixtures";
import { expect, test } from "vitest";
import {
  figureFrame,
  foldOut,
  paperWidth,
  reportBody,
  reportFile,
  section,
  table,
  trusted,
} from "../src/index.ts";
import { sample } from "./sample.ts";

const A4 = { format: "A4" } as const;

test("text is escaped everywhere, and only trusted markup is inserted as it is", () => {
  const bad = '<img src=x onerror="alert(1)">';
  const html = reportBody({
    title: bad,
    subtitle: bad,
    appendixTitle: bad,
    facts: [{ key: bad, value: bad }],
    children: [
      bad,
      section({ id: bad, title: bad, description: bad, children: bad }),
      table({
        label: bad,
        columns: [
          { id: "a", label: bad },
          { id: "b", label: bad },
        ],
        rows: [{ id: "1", cells: { a: bad, b: bad } }],
      }),
      foldOut({ title: bad, print: "appendix", children: bad }),
      figureFrame({ title: bad, figure: trusted("<svg></svg>"), caption: bad, source: bad }),
    ],
  });
  expect(html).not.toContain("<img");
  expect(html).toContain("<svg></svg>");
});

test("a file asks for nothing from outside and runs no script unless it has a mode switch", () => {
  const options = { ...sample, theme: paper, lang: "en", paper: A4 };
  const plain = reportFile(options);
  expect(plain).toContain("default-src 'none'");
  expect(plain).toContain("script-src 'none'");
  expect(plain).not.toContain("<script");
  expect(reportFile({ ...options, modeSwitch: { light: "Light", dark: "Dark" } })).toContain(
    "<script",
  );
});

test("the running title cannot leave the page style", () => {
  const html = reportFile({
    ...sample,
    title: '"}</style><b>\n',
    theme: ledger,
    lang: "en",
    paper: A4,
  });
  expect(html.match(/<\/style>/g)).toHaveLength(1);
  expect(html).not.toContain("<b>");
});

test("the contents list follows the sections with an id, nested ones included", () => {
  const html = reportBody({
    title: "T",
    contentsTitle: "Contents",
    children: section({
      id: "a",
      title: "A",
      children: [
        section({ id: "b", title: "B", level: 3, children: "x" }),
        section({ title: "C", children: "y" }),
      ],
    }),
  });
  expect([...html.matchAll(/<a href="#(\w)">/g)].map((m) => m[1])).toEqual(["a", "b"]);
});

test("an appendix needs its heading", () => {
  const children = foldOut({ title: "All", print: "appendix", children: "row" });
  expect(() => reportBody({ title: "T", children })).toThrow("appendixTitle");
  expect(reportBody({ title: "T", appendixTitle: "Appendix", children })).toContain("kr-appendix");
});

test("the text column is 160 mm on A4", () => {
  expect(paperWidth(A4)).toBe(604);
  expect(paperWidth({ format: "A4", landscape: true })).toBe(933);
});
