import { describe, expect, expectTypeOf, it } from "vitest";
import {
  formatScript,
  HARNESS_OPS,
  type HarnessCommand,
  type HarnessOp,
  parseScript,
  pathMarks,
  type TypedHarnessCommand,
} from "../src/index.ts";

const G = "guard com.example.app";
const TEXT_OPS: readonly HarnessOp[] = ["taplabel", "exists", "type", "frame", "tapcontains"];

// One valid command per op, with the args parseScript must return.
const SAMPLES: Record<HarnessOp, { text: string; args: (string | number)[] }> = {
  app: { text: "app com.example.app", args: ["com.example.app"] },
  activate: { text: "activate com.example.app", args: ["com.example.app"] },
  launch: { text: "launch com.example.app", args: ["com.example.app"] },
  home: { text: "home", args: [] },
  wait: { text: "wait 1.5", args: [1.5] },
  shot: { text: "shot open-1", args: ["open-1"] },
  tree: { text: "tree list_2", args: ["list_2"] },
  guard: { text: G, args: ["com.example.app"] },
  tap: { text: "tap 120 -4.5", args: [120, -4.5] },
  press: { text: "press 10 20 0.8", args: [10, 20, 0.8] },
  drag: { text: "drag 300 200 40 200 0.1 1500 0.3", args: [300, 200, 40, 200, 0.1, 1500, 0.3] },
  path: {
    text: "path 380,300 e:200,300,0.4 h:0.5 M:150,300,0.1 H:0.2 m:100,300,0.2 shots:0.3,0.6 trees:0.5",
    args: [
      "380,300",
      "e:200,300,0.4",
      "h:0.5",
      "M:150,300,0.1",
      "H:0.2",
      "m:100,300,0.2",
      "shots:0.3,0.6",
      "trees:0.5",
    ],
  },
  tapid: { text: "tapid probeToggle", args: ["probeToggle"] },
  taplabel: { text: "taplabel Present sheet", args: ["Present sheet"] },
  exists: { text: "exists Detail", args: ["Detail"] },
  type: { text: "type hello world", args: ["hello world"] },
  frame: { text: "frame Probe toggle", args: ["Probe toggle"] },
  tapcontains: { text: "tapcontains Present", args: ["Present"] },
  value: { text: "value probeToggle", args: ["probeToggle"] },
  pinch: { text: "pinch 200 400 80 240 0.5", args: [200, 400, 80, 240, 0.5] },
  state: { text: "state", args: [] },
  clock: { text: "clock start", args: ["start"] },
};

describe("every op", () => {
  it.each(HARNESS_OPS)("%s parses to its args and back to the same text", (op) => {
    const s = SAMPLES[op];
    const r = parseScript(`${G} ; ${s.text}`);
    expect(r.errors).toEqual([]);
    expect(r.commands[1]).toEqual({ op, args: s.args });
    expect(r.script).toBe(`${G} ; ${s.text}`);
  });

  it.each(HARNESS_OPS)("%s refuses one argument too many", (op) => {
    const r = parseScript(`${G} ; ${SAMPLES[op].text} extra`);
    // a text op takes the extra word into its text; path reads it as a bad segment
    if (TEXT_OPS.includes(op)) {
      expect(r.errors).toEqual([]);
      expect(r.commands[1]).toEqual({ op, args: [`${SAMPLES[op].args[0]} extra`] });
    } else {
      expect(r.errors).toHaveLength(1);
      expect(r.commands).toEqual([]);
    }
  });

  it.each(HARNESS_OPS.filter((op) => SAMPLES[op].args.length > 0))(
    "%s refuses a missing argument",
    (op) => {
      const words = SAMPLES[op].text.split(" ");
      const r = parseScript(`${G} ; ${words.slice(0, op === "path" ? 1 : -1).join(" ")}`);
      if (op === "path") {
        expect(r.errors[0]).toMatch(/starts with x0,y0/);
      } else if (TEXT_OPS.includes(op) && words.length > 2) {
        // a text op with one word fewer is still text: the shorter text
        expect(r.errors).toEqual([]);
        expect(r.commands[1]).toEqual({ op, args: [words.slice(1, -1).join(" ")] });
      } else {
        expect(r.errors).toHaveLength(1);
      }
    },
  );
});

describe("numbers the runner would crash on", () => {
  it.each([".5", "5.", "1e3", "NaN", "Infinity", "0x10", "1,5", "-", "+1", "１"])(
    "tap %s 10",
    (n) => {
      const r = parseScript(`${G} ; tap ${n} 10`);
      expect(r.errors).toEqual([expect.stringContaining("argument 1")]);
    },
  );

  it.each([
    ["wait 123456789012345678901234567890", /out of range \(seconds, 0 to 600\)/],
    ["wait 1000000000000000000000", /out of range/],
    ["wait 600.000001", /out of range/],
    ["wait 0.0000001", /more than 6 decimal places/],
    ["wait 0.0000000000000000000001", /more than 6 decimal places/],
    ["tap 10001 1", /out of range \(screen points, -10000 to 10000\)/],
    ["tap 1 -10000.5", /out of range/],
    ["press 1 2 601", /out of range/],
    ["drag 1 2 3 4 0.1 100001 0.1", /out of range \(points per second, above 0, up to 100000\)/],
    ["drag 1 2 3 4 0.1 1500 1e3", /is not a decimal/],
    ["pinch 1 1 1 1 99999999999999999999999", /out of range/],
    ["pinch 1 1 10001 1 0.5", /out of range/],
    ["path 1,1 m:2,2,1000000000000000000000", /out of range/],
    ["path 1,1 m:20000,2,0.1", /out of range/],
    ["path 99999,1 h:0.1", /start "99999" is out of range/],
    ["path 1,1 h:601", /out of range/],
    ["path 1,1 H:0.12345678", /decimal places/],
    ["path 1,1 h:1 shots:0.1,700", /out of range/],
    ["wait -1", /seconds/],
    ["press 1 2 -0.1", /seconds/],
    ["drag 1 2 3 4 0.1 0 0.1", /above 0/],
    ["pinch 1 2 -3 4 0.5", /points, 0 to 10000/],
    ["clock pause", /start or stop/],
    ["activate app", /bundle id/],
    ["shot ../escape", /name/],
    ["shot .hidden", /name/],
  ])("%s", (cmd, msg) => {
    const r = parseScript(`${G} ; ${cmd}`);
    expect(r.errors[0]).toMatch(msg);
    expect(r.script).toBe("");
  });

  it.each([
    "wait 600",
    "wait 0.000001",
    "tap -10000 10000",
    "drag 1 2 3 4 0 100000 600",
    "wait 007.50",
  ])("%s is at the edge and keeps its value through the canonical script", (cmd) => {
    const r = parseScript(`${G} ; ${cmd}`);
    expect(r.errors).toEqual([]);
    const again = parseScript(r.script);
    expect(again.errors).toEqual([]);
    expect(again.commands).toEqual(r.commands);
    expect(again.script).toBe(r.script);
  });
});

describe("separators and spacing", () => {
  it.each([
    ["tap 1 2;shot a", /must be written " ; "/],
    ["tap 1 2 ;shot a", /must be written " ; "/],
    ["tap 1 2; shot a", /must be written " ; "/],
    ["; tap 1 2", /must be written " ; "/],
    ["type a;b", /must be written " ; "/],
    ["tap 1 2\nshot a", /line break/],
    ["tap 1 2 ;\tshot a", /line break, tab/],
    ["", /empty/],
    ["   ", /empty/],
    [" ; ", /no commands, only separators/],
    [" ;  ; ", /no commands, only separators/],
    ["  ;   ", /no commands, only separators/],
    [`${G} ; ; tap 1 2`, /two separators need a command between them/],
  ])("%j is refused", (s, msg) => {
    const r = parseScript(s);
    expect(r.errors.join("\n")).toMatch(msg);
    expect(r.commands).toEqual([]);
    expect(r.script).toBe("");
  });

  it("tolerates extra spaces and gives the canonical form", () => {
    const r = parseScript(`  ${G}  ;  tap  1   2  `);
    expect(r.errors).toEqual([]);
    expect(r.script).toBe(`${G} ; tap 1 2`);
  });

  it("skips an empty command with a warning", () => {
    const r = parseScript(`${G} ;  ; tap 1 2`);
    expect(r.commands.map((c) => c.op)).toEqual(["guard", "tap"]);
    expect(r.warnings).toEqual(["command 2 is empty and is skipped"]);
  });

  it("never returns an error-free empty script", () => {
    for (const s of [" ; ", " ;  ; ", "  ;   ", ";", " \u00A0 "]) {
      const r = parseScript(s);
      expect(r.errors.length > 0 || r.script !== "").toBe(true);
    }
  });

  it("keeps a no-break space at the start of text without a spacing warning", () => {
    const r = parseScript(`${G} ; type \u00A0x`);
    expect(r.warnings).toEqual([]);
    expect(r.commands[1]?.args).toEqual(["\u00A0x"]);
    expect(r.script).toBe(`${G} ; type \u00A0x`);
    expect(formatScript([{ op: "type", args: ["\u00A0x\u00A0"] }])).toBe("type \u00A0x\u00A0");
  });

  it("warns about a script too long for the environment variable that carries it", () => {
    const long = Array.from({ length: 20_000 }, () => "tap 100 200").join(" ; ");
    const r = parseScript(`${G} ; ${long}`);
    expect(r.errors).toEqual([]);
    expect(r.warnings.at(-1)).toMatch(/environment variable.*split it into several runs/);
    expect(parseScript(`${G} ; tap 1 2`).warnings).toEqual([]);
  });

  it("refuses a script of only separators once, without advice that leaves it empty", () => {
    for (const s of [" ; ; ", ";", " ;; ", " ; ;  ; "]) {
      expect(parseScript(s).errors).toEqual([
        "the script has no commands, only separators and spaces",
      ]);
    }
  });

  it("parses long runs of spaces in linear time", () => {
    const n = 256 * 1024;
    for (const s of [
      `${G} ; type a${" ".repeat(n)}b`,
      `${G} ; tap 1${" ".repeat(n)}2`,
      `${G} ; type ${"a ".repeat(n / 2)}`,
      `${G} ;${" ".repeat(n)}; tap 1 2`,
    ]) {
      const t0 = performance.now();
      const r = parseScript(s);
      expect(performance.now() - t0).toBeLessThan(2000);
      expect(r.errors.length > 0 || r.script.length > 0).toBe(true);
    }
    expect(parseScript(`${G} ; type a${" ".repeat(n)}b`).warnings).toEqual([
      "command 2 (type): runs of spaces in the text are read as one space",
    ]);
  });

  it("warns that runs of spaces in text collapse", () => {
    const r = parseScript(`${G} ; type a  b`);
    expect(r.commands[1]?.args).toEqual(["a b"]);
    expect(r.warnings[0]).toMatch(/runs of spaces/);
  });

  it("names the command and the token", () => {
    expect(parseScript(`${G} ; tapp 1 2`).errors).toEqual([
      expect.stringMatching(/^command 2: unknown op "tapp"; known: app, activate/),
    ]);
    expect(parseScript(`${G} ; tap 1 x`).errors).toEqual([
      'command 2 (tap): argument 2 "x" is not a decimal number of screen points',
    ]);
  });

  it("reports every error, not only the first", () => {
    expect(parseScript("tap 1 ; wait x ; nope").errors).toHaveLength(3);
  });
});

describe("path", () => {
  it.each([
    ["path 1 m:2,3,0.1", /starts with x0,y0/],
    ["path 1,2,3 m:2,3,0.1", /starts with x0,y0/],
    ["path 1,2 m:2,3", /takes three values, x,y,seconds; got 2/],
    ["path 1,2 m:2,3,0.1,4", /takes three values, x,y,seconds; got 4/],
    ["path 1,2 m:200,10,0.4,5", /^(?!.*0 or more).*got 4$/],
    ["path 1,2 m:2,3,-1", /seconds 0 or more/],
    ["path 1,2 m:2,,3,0.1", /is not <kind>/],
    ["path 1,2 m2,3,0.1", /is not <kind>/],
    ["path 1,2 h:-1", /one duration/],
    ["path 1,2 H:0.1,0.2", /one duration in seconds; got 2 values/],
    ["path 1,2 x:1", /unknown segment "x"/],
    ["path 1,2 h:1 shots:0.1 shots:0.2", /given twice/],
    ["path 1,2 h:1 trees:-0.1", /0 seconds or more/],
  ])("%s", (cmd, msg) => {
    expect(parseScript(`${G} ; ${cmd}`).errors[0]).toMatch(msg);
  });

  it("warns about a path that never moves or holds", () => {
    expect(parseScript(`${G} ; path 1,2`).warnings).toEqual([
      expect.stringMatching(/no move or hold/),
    ]);
  });

  it("writes its numbers in canonical form, as other ops do", () => {
    const r = parseScript(`${G} ; path 010,-0 m:200.50,10,0.40 h:1.0 shots:0.10,00.2`);
    expect(r.errors).toEqual([]);
    expect(r.commands[1]?.args).toEqual(["10,0", "m:200.5,10,0.4", "h:1", "shots:0.1,0.2"]);
    expect(r.script).toBe(`${G} ; path 10,0 m:200.5,10,0.4 h:1 shots:0.1,0.2`);
    expect(formatScript([{ op: "path", args: ["010,-0", "m:200.50,10,0.40"] }])).toBe(
      "path 10,0 m:200.5,10,0.4",
    );
  });

  it("warns about motions of 0 s and paths longer than any one duration", () => {
    expect(parseScript(`${G} ; path 1,2 m:3,4,0 H:0 h:0.5`).warnings).toEqual([
      expect.stringMatching(/"m:3,4,0", "H:0" last 0 s, .*one 60 Hz sample/),
    ]);
    expect(parseScript(`${G} ; pinch 100 100 50 200 0`).warnings).toEqual([
      expect.stringMatching(/^command 2 \(pinch\): lasts 0 s/),
    ]);
    expect(parseScript(`${G} ; path 1,2 h:600 h:600`).warnings).toEqual([
      expect.stringMatching(/the path lasts 1200 s, longer than any one duration may be \(600 s\)/),
    ]);
    expect(parseScript(`${G} ; path 1,2 h:300 h:300 ; pinch 1 1 1 2 0.2`).warnings).toEqual([]);
  });

  it("warns about marks after the lift", () => {
    const r = parseScript(`${G} ; path 1,2 m:3,4,0.2 shots:0.1,0.9 trees:0.2`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([
      expect.stringMatching(/shots at 0.9 s fall after the finger lifts \(0.26 s\)/),
    ]);
  });
});

describe("guards", () => {
  it("warns when activate is not followed by a guard", () => {
    const r = parseScript("activate com.example.app ; tap 1 2");
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([
      'command 1: no guard right after it; put "guard com.example.app" next so no touch lands in another app',
      "command 2 touch with no guard in effect",
    ]);
  });

  it("warns when launch ends the script without a guard", () => {
    expect(parseScript("launch com.example.app").warnings).toEqual([
      'command 1: no guard after it; put "guard com.example.app" next so no touch lands in another app',
    ]);
  });

  it("reports a guard on another app than the one just brought forward once, as an error", () => {
    const r = parseScript("activate com.example.app ; guard com.example.other");
    expect(r.errors).toEqual([
      "command 2 (guard): the guard names com.example.other, but com.example.app is frontmost (command 1 brought it forward); the runner aborts here",
    ]);
    expect(r.warnings).toEqual([]);
  });

  it("keeps the app in use across home, so clock returns to it", () => {
    expect(
      parseScript("activate com.example.app ; guard com.example.app ; home ; clock start ; tap 1 2")
        .errors,
    ).toEqual([]);
  });

  it("is quiet for the usual shape", () => {
    expect(
      parseScript("activate com.example.app ; guard com.example.app ; tree t ; tap 1 2").warnings,
    ).toEqual([]);
  });

  const touching: HarnessOp[] = [
    "tap",
    "press",
    "drag",
    "path",
    "pinch",
    "tapid",
    "taplabel",
    "tapcontains",
    "type",
  ];
  it.each(HARNESS_OPS)("%s warns without a guard only when it lands input", (op) => {
    const r = parseScript(SAMPLES[op].text);
    const unguarded = r.warnings.some((w) => w.endsWith("touch with no guard in effect"));
    expect(unguarded).toBe(touching.includes(op));
  });

  it("collects unguarded touches in one warning", () => {
    expect(parseScript("tap 1 2 ; wait 1 ; tap 3 4").warnings).toEqual([
      "commands 1, 3 touch with no guard in effect",
    ]);
  });

  it("lets clock sit between activate and its guard", () => {
    expect(
      parseScript("activate com.example.app ; clock start ; guard com.example.app ; tap 1 2")
        .warnings,
    ).toEqual([]);
  });

  it("still warns when only clock follows activate", () => {
    expect(parseScript("activate com.example.app ; clock start ; tap 1 2").warnings[0]).toMatch(
      /^command 1: no guard right after it/,
    );
  });

  it.each([
    [
      "activate com.example.app ; guard com.example.app ; home ; tap 1 2",
      4,
      "com.apple.springboard is frontmost (command 3 went home)",
    ],
    [
      "activate com.example.app ; guard com.example.app ; tap 1 2 ; home ; type x",
      5,
      "com.apple.springboard is frontmost (command 4 went home)",
    ],
    ["home ; guard com.example.app", 2, "com.apple.springboard is frontmost (command 1 went home)"],
    [
      "activate com.example.app ; guard com.example.app ; guard com.example.other",
      3,
      "com.example.app is frontmost (command 1 brought it forward)",
    ],
    [
      "tap 1 2 ; guard com.example.app ; guard com.example.other",
      3,
      "com.example.app is frontmost (command 2 guards it)",
    ],
    [
      "activate com.example.app ; guard com.example.app ; activate com.example.other ; tapid x",
      4,
      "com.example.other is frontmost (command 3 brought it forward)",
    ],
    [
      "app com.example.other ; activate com.example.app ; guard com.example.app ; app com.example.other ; clock start ; tap 1 2",
      6,
      "com.example.other is frontmost (command 5 returned to it)",
    ],
  ])("refuses a guard certain to abort: %s", (script, at, why) => {
    const r = parseScript(script);
    expect(r.errors).toEqual([expect.stringContaining(`command ${at} (`)]);
    expect(r.errors[0]).toContain(why);
  });

  it.each([
    "home ; guard com.apple.springboard ; taplabel Example",
    "activate com.example.app ; guard com.example.app ; clock start ; tap 1 2",
    "app com.example.app ; guard com.example.app ; tap 1 2", // frontmost unknown: the runner decides
    "activate com.example.app ; guard com.example.app ; taplabel Open ; tap 1 2",
  ])("accepts a guard that matches what is frontmost: %s", (script) => {
    expect(parseScript(script).errors).toEqual([]);
  });

  it("warns about repeated shot names", () => {
    expect(parseScript(`${G} ; shot a ; tree a ; shot a`).warnings).toEqual([
      "command 4: shot a repeats command 2; one overwrites the other",
    ]);
  });
});

describe("path marks", () => {
  it.each(["shot path-2-0-at100ms", "tree pathtree-2-0-at100ms"])(
    "warns that %s may collide",
    (cmd) => {
      expect(parseScript(`${G} ; ${cmd}`).warnings).toEqual([expect.stringMatching(/path mark/)]);
    },
  );

  it("names each mark as the runner does: by time, shots first at the same time", () => {
    const r = parseScript(
      `${G} ;  ; path 0,0 h:1 shots:1,0.000001,0.5 trees:0.5,0.000012 ; path 0,0 h:1 trees:0.0001`,
    );
    expect(pathMarks(r.commands)).toEqual([
      { command: 2, kind: "shot", at: 0.000001, name: "path-2-0-at0ms" },
      { command: 2, kind: "tree", at: 0.000012, name: "pathtree-2-1-at0ms" },
      { command: 2, kind: "shot", at: 0.5, name: "path-2-2-at500ms" },
      { command: 2, kind: "tree", at: 0.5, name: "pathtree-2-3-at500ms" },
      { command: 2, kind: "shot", at: 1, name: "path-2-4-at1000ms" },
      { command: 3, kind: "tree", at: 0.0001, name: "pathtree-3-0-at0ms" },
    ]);
    expect(
      pathMarks([{ op: "path", args: ["0,0", "h:600", "shots:600,123.4565,0.0005,0.0015"] }]).map(
        (m) => m.name,
      ),
    ).toEqual(["path-1-0-at1ms", "path-1-1-at2ms", "path-1-2-at123457ms", "path-1-3-at600000ms"]);
  });

  it("warns about a dot in a shot or tree name, which the result bundle splits off", () => {
    expect(parseScript(`${G} ; shot list.v2`).warnings).toEqual([
      "command 2: shot list.v2 has a dot, and XCTest keeps the part after the last dot apart as a file extension (xcresulttool lists it as list_0_<id>.v2); leave the dot out",
    ]);
    expect(parseScript(`${G} ; tree list-v2`).warnings).toEqual([]);
  });

  it("does not warn for two equal paths: the runner names marks by command", () => {
    expect(parseScript(`${G} ; path 0,0 h:1 shots:0.1 ; path 0,0 h:1 shots:0.1`).warnings).toEqual(
      [],
    );
  });
});

describe("formatScript", () => {
  it("formats commands built in code", () => {
    expect(
      formatScript([
        { op: "activate", args: ["com.example.app"] },
        { op: "guard", args: ["com.example.app"] },
        { op: "drag", args: [300, 200, 40, 200, 0.1, 1500, 1e-6] },
        { op: "type", args: ["hi there"] },
        { op: "tap", args: [-0, 2] },
      ]),
    ).toBe(
      "activate com.example.app ; guard com.example.app ; drag 300 200 40 200 0.1 1500 0.000001 ; type hi there ; tap 0 2",
    );
  });

  it.each([
    [1e-7, /argument 1 1e-7 has no plain decimal form/],
    [1e-21, /argument 1 1e-21 has no plain decimal form/],
    [1e21, /argument 1 1e\+21 has no plain decimal form/],
    [0.1 + 0.2, /argument 1 0.30000000000000004 has no plain decimal form/],
    [601, /out of range/],
  ])("refuses wait %s and names the number", (n, msg) => {
    expect(() => formatScript([{ op: "wait", args: [n] }])).toThrow(msg);
  });

  it.each([
    [{ op: "type", args: ["a ; b"] }],
    [{ op: "type", args: ["a  b"] }],
    [{ op: "type", args: ["line\nbreak"] }],
    [{ op: "tap", args: [1, Number.NaN] }],
    [{ op: "tap", args: [1] }],
    [{ op: "shot", args: ["a b"] }],
  ] as const)("refuses %j", (c) => {
    expect(() => formatScript([c])).toThrow(TypeError);
  });

  it("round-trips every sample", () => {
    // home last: a guard on the example app after it would abort the run
    const ops = [...HARNESS_OPS.filter((op) => op !== "home"), "home" as const];
    const parsed = parseScript(ops.map((op) => SAMPLES[op].text).join(" ; "));
    expect(parsed.errors).toEqual([]);
    expect(formatScript(parsed.commands)).toBe(parsed.script);
  });
});

describe("input that is not a script", () => {
  it.each([
    [undefined, "undefined"],
    [null, "null"],
    [42, "number"],
    [["tap 1 2"], "an array"],
  ])("parseScript(%j) reports an error instead of throwing", (v, got) => {
    // What a script read from configuration can be at run time, past the types.
    expect(Reflect.apply(parseScript, undefined, [v])).toEqual({
      commands: [],
      warnings: [],
      errors: [`the script must be a string, got ${got}`],
      script: "",
    });
  });

  it.each([
    [undefined, /takes an array of commands, got undefined/],
    [[null], /command 1 is null, not \{ op, args \}/],
    [[{ op: "tap", args: null }], /command 1 \(tap\): args must be an array, got null/],
    [[{ op: "tapp", args: [] }], /command 1: unknown op "tapp"/],
    [[{ op: "tap", args: [1, { x: 2 }] }], /command 1 \(tap\): argument 2 is object/],
  ])("formatScript(%j) throws a TypeError that names the command", (v, msg) => {
    const run = () => Reflect.apply(formatScript, undefined, [v]);
    expect(run).toThrow(TypeError);
    expect(run).toThrow(msg);
  });

  it("drops a leading byte-order mark from the canonical script, with a warning", () => {
    const r = parseScript(`\uFEFF${G} ; tap 1 1`);
    expect(r.errors).toEqual([]);
    expect(r.script).toBe(`${G} ; tap 1 1`);
    expect(r.warnings).toEqual([expect.stringMatching(/byte-order mark/)]);
  });
});

describe("messages", () => {
  it("shows invisible characters as escapes", () => {
    expect(parseScript("\u200Btap 1 1").errors[0]).toMatch(
      /^command 1: unknown op "\\u\{200B\}tap"/,
    );
  });

  it("cuts a long token short", () => {
    const [error] = parseScript(`${G} ; wait ${"1".repeat(100_000)}`).errors;
    expect(error).toMatch(/"1{40}\.\.\." \(100000 characters\) is out of range/);
    expect(error?.length).toBeLessThan(200);
  });

  it.each([
    [{ op: "type", args: ["a ; b"] }, /command 2 \(type\): argument 1 "a ; b" contains ";"/],
    [
      { op: "taplabel", args: ["Save; draft"] },
      /command 2 \(taplabel\): argument 1 .* contains ";"/,
    ],
    [
      { op: "tap", args: ["100", 2] },
      /command 2 \(tap\): argument 1 is the string "100"; pass the number/,
    ],
    [
      { op: "shot", args: [5] },
      /command 2 \(shot\): argument 1 is the number 5; pass it as a string/,
    ],
    [
      { op: "type", args: ["a  b"] },
      /command 2 \(type\): argument 1 "a  b" has .* a run of spaces/,
    ],
    [{ op: "type", args: [" a"] }, /command 2 \(type\): argument 1 " a" has a leading/],
    [
      { op: "type", args: ["a", "b"] },
      /command 2 \(type\): takes its text as one string argument, got 2/,
    ],
    [
      { op: "tapid", args: ["save button"] },
      /command 2 \(tapid\): argument 1 "save button" contains a space/,
    ],
    [
      { op: "path", args: [10, 10] },
      /command 2 \(path\): argument 1 is the number 10; path takes its start point and segments as strings such as "10,10"/,
    ],
  ] as const)("formatScript names the command and argument for %j", (c, msg) => {
    expect(() => formatScript([{ op: "guard", args: ["com.example.app"] }, c])).toThrow(msg);
  });
});

describe("a guard already in effect", () => {
  it("covers the same app brought forward again", () => {
    expect(parseScript(`${G} ; launch com.example.app ; tap 1 1`).warnings).toEqual([]);
    expect(parseScript(`${G} ; activate com.example.app ; tap 1 1`).warnings).toEqual([]);
  });

  it("does not cover another app", () => {
    expect(parseScript(`${G} ; activate com.example.other`).warnings).toEqual([
      expect.stringMatching(/^command 2: no guard after it/),
    ]);
  });
});

describe("characters that join a space", () => {
  // The runner splits words with Swift's split(separator: " "), which compares whole characters:
  // a space followed by a combining mark, a zero-width joiner, a variation selector or a
  // skin-tone modifier is one character there, and a prepended mark joins the space after it.
  const OPEN = "activate com.example.app ; guard com.example.app";
  it.each([
    ["taplabel", "\u0301Accent", "U+0301"],
    ["exists", "\u200DLabel", "U+200D"],
    ["frame", "\uFE0FLabel", "U+FE0F"],
    ["tapcontains", "\u{1F3FB}x", "U+1F3FB"],
    ["type", "\u0301x", "U+0301"],
  ])("%s with text starting %j is refused", (op, text, cp) => {
    const r = parseScript(`${OPEN} ; ${op} ${text}`);
    expect(r.errors).toEqual([
      `command 3 (${op}): a space and ${cp} next to it form one character, and the runner splits words only at a space standing alone, so it would not split there; put another character between them or leave the space out`,
    ]);
    expect(r.script).toBe("");
  });

  it("refuses such a space between the arguments of other ops", () => {
    expect(parseScript(`${OPEN} ; tapid \u0301x`).errors[0]).toMatch(
      /^command 3 \(tapid\): a space and U\+0301/,
    );
  });

  it("refuses a command whose last character joins the separator's space", () => {
    expect(parseScript(`${OPEN} ; type a\u0600 ; tap 1 2`).errors[0]).toMatch(
      /^command 3 \(type\): it ends in U\+0600, which joins the space of the following " ; "/,
    );
    // At the end of the script no separator follows.
    expect(parseScript(`${OPEN} ; type a\u0600`).errors).toEqual([]);
  });

  it("keeps such characters inside text, where the runner joins the words back", () => {
    const r = parseScript(`${OPEN} ; type caf\u00E9 \u0301x \u{1F44D}\u{1F3FB} ok`);
    expect(r.errors).toEqual([]);
    expect(r.commands[2]?.args).toEqual(["caf\u00E9 \u0301x \u{1F44D}\u{1F3FB} ok"]);
  });

  it("names the fix for a path point written with a space", () => {
    expect(() => formatScript([{ op: "path", args: ["10, 10", "m:200,10,0.4"] }])).toThrow(
      /argument 1 "10, 10" contains a space; .*such as "10,10"/,
    );
  });

  it("is refused by formatScript too", () => {
    expect(() => formatScript([{ op: "taplabel", args: ["\u0301Accent"] }])).toThrow(
      /command 1 \(taplabel\): a space and U\+0301/,
    );
  });
});

describe("TypedHarnessCommand", () => {
  it("checks each op's arguments at compile time and formats as a HarnessCommand", () => {
    const commands: TypedHarnessCommand[] = [
      { op: "activate", args: ["com.example.app"] },
      { op: "guard", args: ["com.example.app"] },
      { op: "tap", args: [10, 20] },
      { op: "type", args: ["hello world"] },
      { op: "path", args: ["10,10", "m:100,200,0.5"] },
      { op: "clock", args: ["start"] },
      { op: "home", args: [] },
    ];
    expectTypeOf<TypedHarnessCommand>().toExtend<HarnessCommand>();
    expect(formatScript(commands)).toBe(
      "activate com.example.app ; guard com.example.app ; tap 10 20 ; type hello world ; path 10,10 m:100,200,0.5 ; clock start ; home",
    );
    // @ts-expect-error tap takes two numbers
    const missing: TypedHarnessCommand = { op: "tap", args: [10] };
    // @ts-expect-error a coordinate is a number, not a string
    const text: TypedHarnessCommand = { op: "tap", args: ["10", 20] };
    // @ts-expect-error path's start point is the string "x,y"
    const start: TypedHarnessCommand = { op: "path", args: [10, 10] };
    // @ts-expect-error clock takes start or stop
    const clock: TypedHarnessCommand = { op: "clock", args: ["go"] };
    expect([missing, text, start, clock]).toHaveLength(4);
  });
});
