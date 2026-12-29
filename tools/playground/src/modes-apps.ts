// The five chats of the page "Chat modes": invented settings, their tools and what the scripted model does.
import type { InprocTool } from "@keel-kit/agent-contract";
import {
  byMode,
  denyAll,
  type PermissionPolicy,
  type SessionModes,
  standardModes,
  standardPolicies,
} from "@keel-kit/agent-sessions";
import type { Json } from "@keel-kit/base";
import { type ModeOptions, type ToolFormat, toolFormat } from "@keel-kit/chat-state";
import type { Engine } from "./modes-runtime.ts";
import { label } from "./ui.tsx";

/** What a chat can change, and what it has sent. */
export interface Desk {
  value: number;
  sent: readonly string[];
}
export type ChangeDesk = (next: (desk: Desk) => Desk) => void;
export interface Task {
  prompt: string;
  /** Without steps the model only answers. */
  steps: readonly { say: string; tool: string; input: Record<string, string> }[];
  done: string;
  /** Said when a step was refused. */
  kept: string;
}
export interface ModesApp {
  id: string;
  name: string;
  /** What is real about this chat. */
  about: string;
  title: string;
  /** What the changing tool changes. */
  fact: string;
  show(value: number): string;
  start: number;
  sentTitle: string;
  tools(change: ChangeDesk, read: () => Desk): readonly InprocTool[];
  tasks: readonly Task[];
  /** The modes the host makes. Without them the engine's own are offered. */
  host?: { modes: SessionModes; policy: PermissionPolicy };
  engine?: Engine;
  labels?: ModeOptions["labels"];
}

const text = { type: "string" } as const;
function schema(...fields: string[]): Json {
  return {
    type: "object",
    properties: Object.fromEntries(fields.map((f) => [f, text])),
    required: fields,
    additionalProperties: false,
  };
}
const send =
  (change: ChangeDesk, line: string): InprocTool["run"] =>
  async () => {
    change((d) => ({ ...d, sent: [...d.sent, line] }));
    return { content: "Sent: " + line };
  };
const bump =
  (change: ChangeDesk, read: () => Desk, by: number, show: (value: number) => string) =>
  async () => {
    change((d) => ({ ...d, value: d.value + by }));
    return { content: "Now " + show(read().value) };
  };

const euro = (cents: number) => (cents / 100).toFixed(2) + " €";
const bakery: ModesApp = {
  id: "keel",
  name: "Keel's modes",
  about: "Real session manager, scripted model",
  title: "A bakery",
  fact: "Rye bread",
  show: euro,
  start: 380,
  sentTitle: "Orders sent to the mill",
  host: standardModes({ full: true }),
  tools: (change, read) => [
    {
      name: "find_price",
      description: "Look up a price",
      family: "read",
      inputSchema: schema("item"),
      run: async () => ({ content: euro(read().value) }),
    },
    {
      name: "raise_price",
      description: "Raise a price",
      inputSchema: schema("item", "by"),
      run: bump(change, read, 20, euro),
    },
    {
      name: "send_order",
      description: "Send an order to a supplier",
      askFirst: true,
      inputSchema: schema("goods", "supplier"),
      run: send(change, "40 kg rye flour"),
    },
  ],
  tasks: [
    {
      prompt: "What does the rye bread cost?",
      steps: [{ say: "I'll look it up.", tool: "find_price", input: { item: "Rye bread" } }],
      done: "The rye bread costs {result}.",
      kept: "I could not look up the price.",
    },
    {
      prompt: "Raise the rye bread by 0.20 €",
      steps: [
        {
          say: "First I'll check what the rye bread costs today, so that the new price is right.",
          tool: "find_price",
          input: { item: "Rye bread" },
        },
        {
          say: "Now I'll raise it by 0.20 €.",
          tool: "raise_price",
          input: { item: "Rye bread", by: "0.20 €" },
        },
      ],
      done: "Done. {result}.",
      kept: "The price stays as it is.",
    },
    {
      prompt: "Order 40 kg of rye flour",
      steps: [
        {
          say: "I'll write the order to the mill.",
          tool: "send_order",
          input: { goods: "40 kg rye flour", supplier: "Hill Mill" },
        },
      ],
      done: "The order is on its way to the mill.",
      kept: "No order went out.",
    },
  ],
};

const due = (day: number) =>
  new Date(Date.UTC(2027, 2, day)).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
const enquiries: PermissionPolicy = (req, ctx) =>
  ctx.declared?.family === "read"
    ? { verdict: "allow" }
    : {
        verdict: "deny",
        message:
          "Not run. This desk is set to Enquiries, which only answers. The mode can be changed.",
      };
const supervised: PermissionPolicy = (_req, ctx) => ({
  verdict: ctx.declared?.family === "read" ? "allow" : "ask",
});
const library: ModesApp = {
  id: "own",
  name: "An app's own modes",
  about: "Real session manager, scripted model",
  title: "A small library",
  fact: "“Tide Tables” is due",
  show: due,
  start: 9,
  sentTitle: "Reminders sent",
  host: {
    modes: { ids: ["enquiries", "supervised", "evening"], start: "supervised" },
    // The evening rule is Keel's own: it extends loans alone and asks before a tool marked askFirst.
    policy: byMode({ enquiries, supervised, evening: standardPolicies.auto }, denyAll),
  },
  labels: {
    enquiries: {
      name: label("Enquiries"),
      hint: label("Answers questions. Changes no loans and sends no reminders."),
    },
    supervised: {
      name: label("Supervised"),
      hint: label("Asks before each change and each message."),
    },
    evening: {
      name: label("Evening shift"),
      hint: label("Extends loans alone. Asks before messages."),
    },
  },
  tools: (change, read) => [
    {
      name: "find_loan",
      description: "Look up a loan",
      family: "read",
      inputSchema: schema("title"),
      run: async () => ({ content: due(read().value) }),
    },
    {
      name: "extend_loan",
      description: "Extend a loan",
      inputSchema: schema("title", "by"),
      run: bump(change, read, 7, due),
    },
    {
      name: "send_reminder",
      description: "Send a reader a reminder",
      askFirst: true,
      inputSchema: schema("title", "reader"),
      run: send(change, "“Tide Tables”, to reader 118"),
    },
  ],
  tasks: [
    {
      prompt: "When is “Tide Tables” due?",
      steps: [{ say: "I'll check the loan.", tool: "find_loan", input: { title: "Tide Tables" } }],
      done: "It is due on {result}.",
      kept: "I could not look up the loan.",
    },
    {
      prompt: "Extend it by a week",
      steps: [
        {
          say: "First I'll check when the book is due and whether the loan can be extended.",
          tool: "find_loan",
          input: { title: "Tide Tables" },
        },
        {
          say: "It can. I'll add a week.",
          tool: "extend_loan",
          input: { title: "Tide Tables", by: "one week" },
        },
      ],
      done: "Done. {result} is the new date.",
      kept: "The loan stays as it is.",
    },
    {
      prompt: "Remind the reader",
      steps: [
        {
          say: "I'll write the reader a reminder.",
          tool: "send_reminder",
          input: { title: "Tide Tables", reader: "118" },
        },
      ],
      done: "The reminder is out.",
      kept: "No reminder went out.",
    },
  ],
};

const only = "I only answer questions here. The front desk can do that for you.";
const museum: ModesApp = {
  id: "answers",
  name: "Only answers",
  about: "Real session manager, scripted model",
  title: "A museum",
  fact: "Tour today",
  show: (hour) => hour + ":00",
  start: 14,
  sentTitle: "Tickets booked",
  // One mode leaves nothing to choose, so the chat shows no control.
  host: { modes: { ids: ["read"], start: "read" }, policy: standardPolicies.read },
  tools: (_change, read) => [
    {
      name: "find_tour",
      description: "Look up today's tour",
      family: "read",
      inputSchema: schema("day"),
      run: async () => ({ content: museum.show(read().value) }),
    },
  ],
  tasks: [
    {
      prompt: "When is the tour today?",
      steps: [{ say: "I'll look it up.", tool: "find_tour", input: { day: "Today" } }],
      done: "The tour starts at {result}.",
      kept: "I could not look up the tour.",
    },
    { prompt: "Move the tour to 15:00", steps: [], done: only, kept: "" },
    { prompt: "Book two tickets for me", steps: [], done: only, kept: "" },
  ],
};

const lines = (count: number) => count + " lines";
/** The same small website for both engines. The chat shows each tool as that engine names it. */
function website(o: {
  id: string;
  name: string;
  engine: Engine;
  look: Task["steps"][0]["input"];
}): ModesApp {
  return {
    id: o.id,
    name: o.name,
    about: "Stand-in for " + o.name + ", no engine runs",
    title: "A small website",
    fact: "notes/changes.md",
    show: lines,
    start: 12,
    sentTitle: "Versions published",
    engine: o.engine,
    tools: (change, read) => [
      {
        name: "read",
        description: "Read a file",
        inputSchema: schema(...Object.keys(o.look)),
        run: async () => ({ content: lines(read().value) }),
      },
      {
        name: "write",
        description: "Change a file",
        inputSchema: schema("path"),
        run: bump(change, read, 1, lines),
      },
      {
        name: "shell",
        description: "Run a command",
        inputSchema: schema("command"),
        async run() {
          const version = "Version " + (read().sent.length + 1);
          change((d) => ({ ...d, sent: [...d.sent, version] }));
          return { content: version };
        },
      },
    ],
    tasks: [
      {
        prompt: "How long is the change list?",
        steps: [{ say: "I'll read the file.", tool: "read", input: o.look }],
        done: "It has {result}.",
        kept: "I could not read the file.",
      },
      {
        prompt: "Add today's fix to it",
        steps: [
          {
            say: "First I'll read the change list, so that the new line matches the others.",
            tool: "read",
            input: o.look,
          },
          { say: "Now I'll add the line.", tool: "write", input: { path: "notes/changes.md" } },
        ],
        done: "Done. {result}.",
        kept: "The file stays as it is.",
      },
      {
        prompt: "Publish the site",
        steps: [
          {
            say: "I'll run the publish script.",
            tool: "shell",
            input: { command: "./publish.sh" },
          },
        ],
        done: "{result} is online.",
        kept: "Nothing was published.",
      },
    ],
  };
}

export const modesApps: readonly ModesApp[] = [
  bakery,
  library,
  museum,
  website({
    id: "claude",
    name: "Claude Code",
    look: { file_path: "notes/changes.md" },
    engine: {
      modes: { plan: [], default: [], acceptEdits: ["write"], auto: ["write"] },
      start: "default",
      tools: {
        read: { name: "Read", family: "read" },
        write: { name: "Edit", family: "write" },
        shell: { name: "Bash", family: "shell" },
        leave_plan: { name: "ExitPlanMode", family: "other" },
      },
      during: true,
    },
  }),
  website({
    id: "codex",
    name: "Codex",
    look: { command: "cat notes/changes.md" },
    engine: {
      modes: { plan: [], "read-only": [], auto: ["write"] },
      start: "read-only",
      tools: {
        read: { name: "commandExecution", family: "shell" },
        write: { name: "fileChange", family: "write" },
        shell: { name: "commandExecution", family: "shell" },
      },
      during: false,
    },
  }),
];

const word = (v: string) => v.trim().length > 0 && v.length < 60;
function say<K extends string>(
  server: string,
  name: string,
  fields: Record<K, (value: string) => boolean>,
  words: (
    v: Readonly<Record<K, string>>,
  ) => readonly [activity: string, permission: string, running: string, outcome: string],
  family: ToolFormat["family"] = "mcp",
): ToolFormat {
  return toolFormat({
    server,
    name: "mcp__" + server + "__" + name,
    family,
    fields,
    phrase(values) {
      const [activity, permission, running, outcome] = words(values);
      return {
        activity: label(activity),
        permission: label(permission),
        running: label(running),
        outcome: label(outcome),
      };
    },
  });
}
/** The apps' own words for their tools. An engine's tools keep the words of the chat. */
export const modesFormats: readonly ToolFormat[] = [
  say(
    "keel",
    "find_price",
    { item: word },
    (v) => [
      `Look up the price of ${v.item}`,
      "",
      `Looking up the price of ${v.item}…`,
      `Looked up the price of ${v.item}`,
    ],
    "read",
  ),
  say("keel", "raise_price", { item: word, by: word }, (v) => [
    `Raise ${v.item} by ${v.by}`,
    `Raise ${v.item} by ${v.by}?`,
    `Raising ${v.item} by ${v.by}…`,
    `Raised ${v.item} by ${v.by}`,
  ]),
  say("keel", "send_order", { goods: word, supplier: word }, (v) => [
    `Order ${v.goods} from ${v.supplier}`,
    `Send the order for ${v.goods} to ${v.supplier}?`,
    `Ordering ${v.goods} from ${v.supplier}…`,
    `Ordered ${v.goods} from ${v.supplier}`,
  ]),
  say(
    "own",
    "find_loan",
    { title: word },
    (v) => [
      `Look up the loan of “${v.title}”`,
      "",
      `Looking up the loan of “${v.title}”…`,
      `Looked up the loan of “${v.title}”`,
    ],
    "read",
  ),
  say("own", "extend_loan", { title: word, by: word }, (v) => [
    `Extend “${v.title}” by ${v.by}`,
    `Extend “${v.title}” by ${v.by}?`,
    `Extending “${v.title}” by ${v.by}…`,
    `Extended “${v.title}” by ${v.by}`,
  ]),
  say("own", "send_reminder", { title: word, reader: word }, (v) => [
    `Remind reader ${v.reader} about “${v.title}”`,
    `Send reader ${v.reader} a reminder about “${v.title}”?`,
    `Reminding reader ${v.reader} about “${v.title}”…`,
    `Reminded reader ${v.reader} about “${v.title}”`,
  ]),
  say(
    "answers",
    "find_tour",
    { day: word },
    () => ["Look up today's tour", "", "Looking up today's tour…", "Looked up today's tour"],
    "read",
  ),
];
