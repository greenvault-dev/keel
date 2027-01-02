import { ledger, paper } from "@keel-kit/theme/fixtures";
import { expect, test } from "vitest";
import {
  figureFrame,
  foldOut,
  groups,
  LISTEN_SCRIPT,
  listening,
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
    id: text,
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
      tabs({ id: bad, label: bad, print: "all", tabs: [{ label: bad, children: bad }] }),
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
});
