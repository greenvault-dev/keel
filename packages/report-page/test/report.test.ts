import { ledger, paper } from "@keel-kit/theme/fixtures";
import { expect, test } from "vitest";
import {
  figureFrame,
  foldOut,
  groups,
  LISTEN_SCRIPT,
  listening,
  paperHeight,
  paperWidth,
  reportBody,
  reportFile,
  section,
  table,
  tabs,
  toggle,
  trusted,
} from "../src/index.ts";
import { sample } from "./sample.ts";

const A4 = { format: "A4" } as const;

const strip = { drawing: trusted("<svg></svg>"), from: 0, to: 1 };
const heard = (sound?: string, text = "Hello.") =>
  listening({
    id: `${text}l`,
    listen: text,
    stop: text,
    read: text,
    print: "open",
    clips: [
      {
        name: text,
        note: text,
        strip,
        lines: [{ at: 0, speaker: text, text, translation: text }],
        ...(sound === undefined ? {} : { sound }),
      },
    ],
  });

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
        rows: [{ id: "1", group: bad, cells: { a: bad, b: bad } }],
      }),
      foldOut({ title: bad, print: "appendix", children: bad }),
      groups({ items: [{ name: bad, text: bad }] }),
      tabs({ id: `${bad}t`, label: bad, print: "all", tabs: [{ label: bad, children: bad }] }),
      toggle({ label: bad, off: bad, on: bad }),
      heard(bad, bad),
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

test("a file plays only sound it holds, and carries the script for it only then", () => {
  const file = (children: ReturnType<typeof heard>) =>
    reportFile({ title: "T", children, theme: paper, lang: "en", paper: A4 });
  const held = file(heard("data:audio/mp4;base64,AAAA"));
  expect(held).toContain(LISTEN_SCRIPT);
  expect(held).toContain("script-src 'unsafe-inline'");
  const silent = file(heard());
  expect(silent).toContain("script-src 'none'");
  expect(silent).not.toContain("<button");
  expect(() => file(heard("/call.mp4"))).toThrow("data URL");
});

test("an image from outside is refused, because the file would show a broken one", () => {
  const children = trusted('<img alt="" src="https://example.com/a.png">');
  const page = { title: "T", theme: paper, lang: "en", paper: A4 };
  expect(() => reportFile({ ...page, children })).toThrow("data URLs");
});

test("an id may occur once, and the copy for paper does not count as a second one", () => {
  const cases = tabs({
    id: "t",
    label: "Case",
    print: "all",
    tabs: [{ label: "A", children: "x" }],
  });
  expect(() => reportBody({ title: "T", children: [cases, cases] })).toThrow('id "t"');
  const moved = reportBody({
    title: "T",
    appendixTitle: "Appendix",
    children: foldOut({ title: "All", print: "appendix", children: [cases, heard("data:,")] }),
  });
  // Radio buttons of the same name would switch each other off.
  expect(moved.match(/name="t"/g)).toHaveLength(1);
  expect(moved.match(/<audio/g)).toHaveLength(1);
});

test("mistakes that a file run without a type check would print are named", () => {
  // @ts-expect-error -- `condition && part` leaves a false behind
  expect(() => reportBody({ title: "T", children: [false] })).toThrow("got false");
  // @ts-expect-error -- a drawing is not markup yet
  expect(() => trusted({ nodes: [] })).toThrow("figureSvg");
  // @ts-expect-error -- markup has to be marked as trusted
  expect(() => figureFrame({ figure: "<svg></svg>" })).toThrow("trusted");
  const columns = [{ id: "a", label: "A" }];
  expect(() => table({ label: "L", columns, rows: [{ id: "1", cells: { b: "x" } }] })).toThrow(
    '"b"',
  );
});

test("sound inside tabs and a tick box still reaches the page", () => {
  const nested = tabs({
    id: "t",
    label: "Case",
    print: "all",
    tabs: [{ label: "A", children: toggle({ label: "B", off: "", on: heard("data:,") }) }],
  });
  expect(nested.sound).toBe(true);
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
  expect(paperHeight(A4)).toBe(963);
});

test("the words show the times of their strip", () => {
  const clip = {
    name: "Call",
    strip,
    zero: 3,
    lines: [0, 9.8].map((at) => ({ at, speaker: "Caller", text: "Hello?" })),
  };
  const { html } = listening({
    id: "a",
    listen: "Listen",
    stop: "Stop",
    read: "Read",
    print: "open",
    clips: [clip],
  });
  expect([...html.matchAll(/kr-at">([^<]*)/g)].map((m) => m[1])).toEqual(["−0:03", "0:07"]);
  expect([...html.matchAll(/data-at="([^"]*)/g)].map((m) => m[1])).toEqual(["0", "9.8"]);
});
