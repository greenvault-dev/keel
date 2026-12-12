// FakeDriver: a Driver over scripted screens and accessibility trees, on an injected clock. It writes no
// files; shot and trace hand back artifacts with paths inside scratch and record them.
import type { Clock } from "@keel-kit/base";
import { LEVELS, type Level } from "@keel-kit/log";
import { redactUrl } from "@keel-kit/log/redact";
import { err, ok, type Result } from "@keel-kit/result";
import { assertNever, invariant } from "@keel-kit/result/invariant";
import type {
  A11yNode,
  Artifact,
  Driver,
  LogEntry,
  LogsOptions,
  Measurement,
  OpenTarget,
  Rect,
  RequestEntry,
  RequestsOptions,
  SessionState,
  TapReport,
  TeardownReport,
  TypeVia,
} from "../driver.ts";
import {
  checkPoint,
  checkTimeout,
  type DriveFailure,
  DriveFailures,
  needsOwnerFailure,
  unsupported,
} from "../failures.ts";
import { urlMatches, writeLocator } from "../grammar.ts";
import {
  type Condition,
  DEFAULT_TIMEOUT_MS,
  type Locator,
  type NeedsOwnerReason,
  type Point,
  type TargetKind,
  UNITS_BY_TARGET,
  VERBS,
  type Verb,
} from "../model.ts";
import { artifactPath } from "../scratch.ts";
import { type Probe, pollUntil } from "../wait.ts";

/** A log line a screen produces when it is entered. */
export interface FakeLogLine {
  readonly level: Level;
  readonly text: string;
  /** Default `console`. */
  readonly source?: string;
}

/** A request a screen starts when it is entered; it ends `ms` later on the clock (default 0). */
export interface FakeRequest {
  readonly url: string;
  readonly method?: string;
  readonly status?: number;
  readonly ms?: number;
}

/**
 * One scripted screen. Nodes are matched by id, role and name, text, label, `#id` for css, and by frame
 * for points; a node whose states include `hidden` is not visible, one with `covered` refuses taps.
 */
export interface FakeScreen {
  readonly name: string;
  readonly tree: A11yNode;
  readonly url?: string;
  readonly title?: string;
  readonly app?: string;
  readonly keyboardUp?: boolean;
  /** Tapping the node with this id moves to the named screen. */
  readonly taps?: Readonly<Record<string, string>>;
  /** Pressing this key moves to the named screen. */
  readonly keys?: Readonly<Record<string, string>>;
  /** After `ms` on this screen the fake moves to `to` by itself, measured on the clock. */
  readonly after?: { readonly ms: number; readonly to: string };
  /**
   * Emitted each time the screen is entered, as a page logs again when it reloads: the start screen at
   * construction, and again on every open or move that lands on it.
   */
  readonly logs?: readonly FakeLogLine[];
  /** Started each time the screen is entered, like `logs`. */
  readonly requests?: readonly FakeRequest[];
  /**
   * The screen stands for a state only the owner can resolve (a locked device, a trust prompt). While it
   * shows, every verb fails with NEEDS_OWNER and this reason, and a wait ends with it on the look that sees it.
   */
  readonly needsOwner?: NeedsOwnerReason;
}

export interface FakeDriverOptions {
  /**
   * The clock screens and waits run on. `wait` looks once at once and then sleeps on this clock between
   * looks, so on a fake clock a wait whose condition does not hold yet settles only while the test advances
   * the clock: start the wait, advance, then await it (the contract's `pass` does the same).
   */
  readonly clock: Clock;
  /** The scratch directory artifact paths are placed in. */
  readonly scratch: string;
  /** The first screen is the start screen. Names are unique. */
  readonly screens: readonly FakeScreen[];
  /** Default `web`. */
  readonly kind?: TargetKind;
  /** Default every verb. */
  readonly capabilities?: Iterable<Verb>;
  /** URL -> screen name, for open({ url }). A key matches the whole URL exactly, query and fragment included. */
  readonly routes?: Readonly<Record<string, string>>;
  /** App identifier -> screen name, for open({ app }). */
  readonly apps?: Readonly<Record<string, string>>;
  /** Answers eval and js= conditions; without it eval answers undefined. */
  readonly eval?: (js: string, screen: FakeScreen) => unknown;
  /** Time between looks while waiting; default 50 ms. */
  readonly pollMs?: number;
}

/** One call the fake received, in order. */
export interface FakeCall {
  readonly verb: Verb | "state" | "close";
  readonly args: readonly unknown[];
}

interface Found {
  readonly node: A11yNode;
}

const STARTING_PID = 1000;

function rank(level: Level): number {
  return LEVELS.indexOf(level);
}

function centre(frame: Rect): Point {
  return { unit: frame.unit, x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
}

function contains(frame: Rect, p: Point): boolean {
  return (
    frame.unit === p.unit &&
    p.x >= frame.x &&
    p.y >= frame.y &&
    p.x <= frame.x + frame.width &&
    p.y <= frame.y + frame.height
  );
}

function matches(l: Locator, n: A11yNode): boolean {
  switch (l.by) {
    case "css":
      return l.selector.startsWith("#") && n.id === l.selector.slice(1);
    case "role":
      return n.role === l.role && (l.name === undefined || n.name === l.name);
    case "text":
      return l.exact === true
        ? n.name === l.text || n.value === l.text
        : (n.name?.includes(l.text) ?? false) || (n.value?.includes(l.text) ?? false);
    case "label":
      return n.name === l.label;
    case "id":
      return n.id === l.id;
    case "point":
      return n.frame !== undefined && contains(n.frame, l.at);
    default:
      return assertNever(l, "Locator");
  }
}

function walk(n: A11yNode, visit: (n: A11yNode) => void): void {
  visit(n);
  for (const c of n.children ?? []) walk(c, visit);
}

function hidden(n: A11yNode): boolean {
  return n.states?.includes("hidden") ?? false;
}

/** A Driver over scripted screens. Each instance keeps its own state. */
export class FakeDriver implements Driver {
  readonly kind: TargetKind;
  readonly capabilities: ReadonlySet<Verb>;
  /** Every call, in order. */
  readonly calls: FakeCall[] = [];
  /** Every artifact handed out, in order. */
  readonly artifacts: Artifact[] = [];

  readonly #o: FakeDriverOptions;
  readonly #screens: ReadonlyMap<string, FakeScreen>;
  readonly #startedAt: number;
  #screen: FakeScreen;
  #enteredAt: number;
  #values = new Map<string, string>();
  #focused: string | undefined;
  #logs: LogEntry[] = [];
  #requests: (Omit<RequestEntry, "endedAt"> & { readonly endsAt: number })[] = [];
  #failNext = new Map<Verb, DriveFailure>();
  #tracing = false;
  #closed = false;
  #pid: number | undefined;
  #nextPid = STARTING_PID;
  /** Shot paths handed out, lower-cased, so no shot reuses one, whatever the file system's case rule. */
  #shotPaths = new Set<string>();
  #traces = 0;

  constructor(o: FakeDriverOptions) {
    const [first] = o.screens;
    invariant(first !== undefined, "FakeDriver needs at least one screen");
    const screens = new Map<string, FakeScreen>();
    for (const s of o.screens) {
      invariant(!screens.has(s.name), `screen ${s.name} is declared twice`);
      screens.set(s.name, s);
    }
    const targets = [
      ...o.screens.flatMap((s) => [
        ...Object.values(s.taps ?? {}),
        ...Object.values(s.keys ?? {}),
        ...(s.after === undefined ? [] : [s.after.to]),
      ]),
      ...Object.values(o.routes ?? {}),
      ...Object.values(o.apps ?? {}),
    ];
    for (const t of targets) invariant(screens.has(t), `no screen named ${t}`);
    this.#o = o;
    this.#screens = screens;
    this.kind = o.kind ?? "web";
    const caps = new Set<Verb>(o.capabilities ?? VERBS);
    for (const v of caps) invariant(VERBS.includes(v), `unknown verb ${v}`);
    this.capabilities = caps;
    this.#startedAt = o.clock.now();
    this.#screen = first;
    this.#enteredAt = this.#startedAt;
    this.#enter(first);
  }

  /** The screen shown now, after any timed move that has fallen due. */
  get screen(): FakeScreen {
    return this.#current();
  }

  /** The next call of `verb` returns this failure instead of doing anything. */
  failNext(verb: Verb, failure: DriveFailure): void {
    this.#failNext.set(verb, failure);
  }

  #current(): FakeScreen {
    for (let s = this.#screen; s.after !== undefined; s = this.#screen) {
      const due = this.#enteredAt + s.after.ms;
      if (this.#o.clock.now() < due) break;
      const next = this.#screens.get(s.after.to);
      invariant(next !== undefined, `no screen named ${s.after.to}`);
      this.#screen = next;
      this.#enteredAt = due;
      this.#enter(next);
    }
    return this.#screen;
  }

  #goto(name: string): void {
    const next = this.#screens.get(name);
    invariant(next !== undefined, `no screen named ${name}`);
    this.#screen = next;
    this.#enteredAt = this.#o.clock.now();
    this.#enter(next);
  }

  #enter(s: FakeScreen): void {
    this.#values = new Map();
    this.#focused = undefined;
    const at = this.#enteredAt;
    for (const l of s.logs ?? []) {
      this.#logs.push({
        mark: this.#logs.length + 1,
        at,
        level: l.level,
        source: l.source ?? "console",
        text: l.text,
      });
    }
    for (const r of s.requests ?? []) {
      this.#requests.push({
        mark: this.#requests.length + 1,
        method: r.method ?? "GET",
        url: redactUrl(r.url),
        startedAt: at,
        endsAt: at + (r.ms ?? 0),
        ...(r.status === undefined ? {} : { status: r.status }),
      });
    }
  }

  /** The capability, closed and scripted-failure checks every verb starts with. */
  #gate(verb: Verb, args: readonly unknown[]): Result<never, DriveFailure> | undefined {
    this.calls.push({ verb, args });
    if (!this.capabilities.has(verb)) return unsupported(verb, this);
    if (this.#closed) {
      return err(
        DriveFailures.make("USAGE", `${verb} on a closed session`, {
          hint: "start a new session",
        }),
      );
    }
    const scripted = this.#failNext.get(verb);
    if (scripted !== undefined) {
      this.#failNext.delete(verb);
      return err(scripted);
    }
    const owner = this.#ownerState();
    return owner === undefined ? undefined : err(owner);
  }

  /** NEEDS_OWNER when the screen shown now stands for an owner state. */
  #ownerState(): DriveFailure | undefined {
    const s = this.#current();
    if (s.needsOwner === undefined) return undefined;
    return needsOwnerFailure(
      s.needsOwner,
      `${s.name} needs the owner (${s.needsOwner})`,
      "ask the owner to resolve it on the device, then run the step again",
    );
  }

  #point(p: Point): Result<never, DriveFailure> | undefined {
    const bad = checkPoint(this.kind, p);
    return bad === undefined ? undefined : err(bad);
  }

  #withValues(n: A11yNode): A11yNode {
    const value = n.id === undefined ? undefined : this.#values.get(n.id);
    const children = n.children?.map((c) => this.#withValues(c));
    return {
      ...n,
      ...(value === undefined ? {} : { value }),
      ...(n.states === undefined ? {} : { states: [...n.states] }),
      ...(children === undefined ? {} : { children }),
    };
  }

  #find(l: Locator): Found | undefined {
    let found: A11yNode | undefined;
    walk(this.#withValues(this.#current().tree), (n) => {
      // Points take the deepest node under them; every other locator the first match.
      if (matches(l, n) && (found === undefined || l.by === "point")) found = n;
    });
    return found === undefined ? undefined : { node: found };
  }

  #notFound(l: Locator): Result<never, DriveFailure> {
    return err(
      DriveFailures.make("TARGET_NOT_FOUND", `nothing matches ${writeLocator(l)}`, {
        hint: "run tree to see what the screen holds",
      }),
    );
  }

  #probe(c: Condition): Probe | DriveFailure {
    return this.#ownerState() ?? this.#look(c);
  }

  #look(c: Condition): Probe {
    const s = this.#current();
    switch (c.kind) {
      case "visible":
      case "hidden": {
        const f = this.#find(c.at);
        const seen = f === undefined ? "not found" : hidden(f.node) ? "hidden" : "visible";
        return { met: (seen === "visible") === (c.kind === "visible"), last: seen };
      }
      case "text": {
        let present = false;
        walk(this.#withValues(s.tree), (n) => {
          if ((n.name?.includes(c.text) ?? false) || (n.value?.includes(c.text) ?? false))
            present = true;
        });
        return { met: present, last: present ? "present" : "absent" };
      }
      case "url":
        return { met: s.url !== undefined && urlMatches(s.url, c.pattern), last: s.url ?? "none" };
      case "js": {
        const v = this.#o.eval?.(c.expr, s);
        return { met: Boolean(v), last: String(v) };
      }
      case "frontmost":
        return { met: s.app === c.app, last: s.app ?? "none" };
      case "keyboard": {
        const up = s.keyboardUp === true;
        return { met: up === c.up, last: up ? "up" : "down" };
      }
      case "quiet": {
        const now = this.#o.clock.now();
        const inFlight = this.#requests.filter((r) => r.endsAt > now).length;
        if (inFlight > 0) return { met: false, last: `${inFlight} in flight` };
        const lastEnd = Math.max(this.#startedAt, ...this.#requests.map((r) => r.endsAt));
        const quiet = now - lastEnd;
        return { met: quiet >= c.quietMs, last: `quiet for ${quiet} ms` };
      }
      default:
        return assertNever(c, "Condition");
    }
  }

  async open(to: OpenTarget): Promise<Result<{ pid?: number }, DriveFailure>> {
    const gated = this.#gate("open", [to]);
    if (gated !== undefined) return gated;
    if ("url" in to) {
      const name = this.#o.routes?.[to.url];
      if (name === undefined) {
        return err(
          DriveFailures.make("LAUNCH_FAILED", `no screen answers ${redactUrl(to.url)}`, {
            hint: "routes match the whole URL exactly, query and fragment included: add this URL to the fake's routes",
          }),
        );
      }
      this.#goto(name);
      return ok({});
    }
    const name = this.#o.apps?.[to.app];
    if (name === undefined) {
      return err(
        DriveFailures.make("LAUNCH_FAILED", `app ${to.app} is not installed`, {
          hint: "add the app to the fake's apps",
        }),
      );
    }
    if (this.#pid === undefined || to.relaunch === true) this.#pid = this.#nextPid++;
    this.#goto(name);
    return ok({ pid: this.#pid });
  }

  async tap(
    at: Locator,
    o?: { readonly holdMs?: number },
  ): Promise<Result<TapReport, DriveFailure>> {
    const gated = this.#gate("tap", [at, o]);
    if (gated !== undefined) return gated;
    if (at.by === "point") {
      const bad = this.#point(at.at);
      if (bad !== undefined) return bad;
    }
    const f = this.#find(at);
    if (f === undefined || hidden(f.node)) return this.#notFound(at);
    if (f.node.states?.includes("covered") === true) {
      return err(
        DriveFailures.make("TARGET_COVERED", `${writeLocator(at)} is covered`, {
          hint: "dismiss what lies on top, then tap again",
        }),
      );
    }
    const point =
      at.by === "point" ? at.at : f.node.frame === undefined ? undefined : centre(f.node.frame);
    const s = this.#current();
    if (f.node.id !== undefined) this.#focused = f.node.id;
    const next = f.node.id === undefined ? undefined : s.taps?.[f.node.id];
    if (next !== undefined) this.#goto(next);
    const unit = UNITS_BY_TARGET[this.kind][0] ?? "css";
    return ok({
      at: point ?? { unit, x: 0, y: 0 },
      landing: point === undefined ? "unverified" : "verified",
      target: f.node.name === undefined ? f.node.role : `${f.node.role} "${f.node.name}"`,
    });
  }

  async drag(
    from: Point,
    to: Point,
    o?: { readonly pressMs?: number; readonly ms?: number; readonly holdMs?: number },
  ): Promise<Result<void, DriveFailure>> {
    const gated = this.#gate("drag", [from, to, o]);
    if (gated !== undefined) return gated;
    return this.#point(from) ?? this.#point(to) ?? ok();
  }

  async pinch(
    c: Point,
    scale: number,
    o?: { readonly ms?: number },
  ): Promise<Result<void, DriveFailure>> {
    const gated = this.#gate("pinch", [c, scale, o]);
    if (gated !== undefined) return gated;
    const bad = this.#point(c);
    if (bad !== undefined) return bad;
    if (!(Number.isFinite(scale) && scale > 0)) {
      return err(
        DriveFailures.make("USAGE", "pinch scale must be above 0", {
          hint: "use 2 to zoom in, 0.5 to zoom out",
        }),
      );
    }
    return ok();
  }

  async type(
    text: string,
    o?: { readonly into?: Locator; readonly replace?: boolean; readonly via?: TypeVia },
  ): Promise<Result<{ value?: string }, DriveFailure>> {
    const gated = this.#gate("type", [text, o]);
    if (gated !== undefined) return gated;
    if (o?.via === "runner" && this.kind !== "ios-device") {
      return err(
        DriveFailures.make("USAGE", `typing via runner needs ios-device, not ${this.kind}`, {
          hint: "use via set or via keys",
        }),
      );
    }
    let id = this.#focused;
    if (o?.into?.by === "point") {
      const bad = this.#point(o.into.at);
      if (bad !== undefined) return bad;
    }
    if (o?.into !== undefined) {
      const f = this.#find(o.into);
      if (f === undefined || hidden(f.node)) return this.#notFound(o.into);
      id = f.node.id;
      if (id !== undefined) this.#focused = id;
    }
    if (id === undefined) {
      return err(
        DriveFailures.make("TARGET_NOT_FOUND", "nothing has focus to type into", {
          hint: "pass into, or tap the field first",
        }),
      );
    }
    if (o?.via === "keys" && this.#current().keyboardUp !== true) {
      return err(
        DriveFailures.make("KEYBOARD_NOT_UP", "the on-screen keyboard is not up", {
          hint: "tap the field first, then wait for keyboard=up",
        }),
      );
    }
    const before = o?.replace === true ? "" : (this.#values.get(id) ?? this.#nodeValue(id) ?? "");
    const value = before + text;
    this.#values.set(id, value);
    return ok({ value });
  }

  #nodeValue(id: string): string | undefined {
    let value: string | undefined;
    walk(this.#current().tree, (n) => {
      if (n.id === id && value === undefined) value = n.value;
    });
    return value;
  }

  async key(name: string): Promise<Result<void, DriveFailure>> {
    const gated = this.#gate("key", [name]);
    if (gated !== undefined) return gated;
    if (name === "")
      return err(
        DriveFailures.make("USAGE", "key needs a name", { hint: "for example Enter or Escape" }),
      );
    const next = this.#current().keys?.[name];
    if (next !== undefined) this.#goto(next);
    return ok();
  }

  async scroll(o: {
    readonly into?: Locator;
    readonly dy?: number;
  }): Promise<Result<void, DriveFailure>> {
    const gated = this.#gate("scroll", [o]);
    if (gated !== undefined) return gated;
    if (o.into?.by === "point") {
      const bad = this.#point(o.into.at);
      if (bad !== undefined) return bad;
    }
    if (o.into !== undefined && this.#find(o.into) === undefined) return this.#notFound(o.into);
    return ok();
  }

  async wait(
    c: Condition,
    o?: { readonly timeoutMs?: number },
  ): Promise<Result<{ elapsedMs: number }, DriveFailure>> {
    const gated = this.#gate("wait", [c, o]);
    if (gated !== undefined) return gated;
    if ((c.kind === "visible" || c.kind === "hidden") && c.at.by === "point") {
      const bad = this.#point(c.at.at);
      if (bad !== undefined) return bad;
    }
    const timeoutMs = o?.timeoutMs ?? DEFAULT_TIMEOUT_MS[this.kind];
    const badTimeout = checkTimeout(timeoutMs);
    if (badTimeout !== undefined) return err(badTimeout);
    return pollUntil(() => this.#probe(c), {
      clock: this.#o.clock,
      condition: c,
      timeoutMs,
      pollMs: this.#o.pollMs ?? 50,
      context: () => {
        const s = this.#current();
        return {
          ...(s.title === undefined ? {} : { title: s.title }),
          ...(s.url === undefined ? {} : { url: s.url }),
          recent: this.#logs.filter((l) => l.level === "error").map((l) => l.text),
        };
      },
    });
  }

  /**
   * A named shot is `<name>.png`; an unnamed one is the first of shot-1, shot-2, … not yet handed out. No
   * shot overwrites another: a name whose path the session already handed out, in any case, is USAGE.
   */
  async shot(name?: string): Promise<Result<Artifact, DriveFailure>> {
    const gated = this.#gate("shot", [name]);
    if (gated !== undefined) return gated;
    const path =
      name === undefined ? this.#unnamedShot() : artifactPath(this.#o.scratch, name, "png");
    if (!path.ok) return path;
    if (name !== undefined && this.#shotPaths.has(path.value.toLowerCase())) {
      return err(
        DriveFailures.make(
          "USAGE",
          `shot "${name}" would overwrite an earlier shot of this session`,
          {
            hint: "give the shot a name not used yet in this session, or leave the name out",
          },
        ),
      );
    }
    this.#shotPaths.add(path.value.toLowerCase());
    const a: Artifact = { kind: "screenshot", path: path.value, mime: "image/png" };
    this.artifacts.push(a);
    return ok(a);
  }

  #unnamedShot(): Result<string, DriveFailure> {
    for (let n = 1; ; n += 1) {
      const path = artifactPath(this.#o.scratch, `shot-${n}`, "png");
      if (!path.ok || !this.#shotPaths.has(path.value.toLowerCase())) return path;
    }
  }

  async tree(): Promise<Result<A11yNode, DriveFailure>> {
    const gated = this.#gate("tree", []);
    if (gated !== undefined) return gated;
    return ok(this.#withValues(this.#current().tree));
  }

  async measure(
    at: readonly Locator[],
    o?: { readonly expect?: readonly Condition[] },
  ): Promise<Result<Measurement[], DriveFailure>> {
    const gated = this.#gate("measure", [at, o]);
    if (gated !== undefined) return gated;
    const out: Measurement[] = [];
    for (const l of at) {
      if (l.by === "point") {
        const bad = this.#point(l.at);
        if (bad !== undefined) return bad;
      }
      const f = this.#find(l);
      const text = f?.node.value ?? f?.node.name;
      out.push({
        of: "locator",
        at: l,
        found: f !== undefined,
        ...(f === undefined ? {} : { visible: !hidden(f.node) }),
        ...(f?.node.frame === undefined ? {} : { rect: f.node.frame }),
        ...(text === undefined ? {} : { text }),
      });
    }
    for (const c of o?.expect ?? []) {
      const p = this.#look(c);
      out.push({
        of: "expect",
        condition: c,
        met: p.met,
        ...(p.last === undefined ? {} : { last: p.last }),
      });
    }
    return ok(out);
  }

  async logs(o?: LogsOptions): Promise<Result<LogEntry[], DriveFailure>> {
    const gated = this.#gate("logs", [o]);
    if (gated !== undefined) return gated;
    this.#current();
    const since = o?.sinceMark ?? 0;
    const floor = o?.level === undefined ? 0 : rank(o.level);
    return ok(this.#logs.filter((l) => l.mark > since && rank(l.level) >= floor));
  }

  async requests(o?: RequestsOptions): Promise<Result<RequestEntry[], DriveFailure>> {
    const gated = this.#gate("requests", [o]);
    if (gated !== undefined) return gated;
    this.#current();
    const now = this.#o.clock.now();
    const since = o?.sinceMark ?? 0;
    return ok(
      this.#requests
        .filter((r) => r.mark > since)
        .map(({ endsAt, ...r }) => (endsAt <= now ? { ...r, endedAt: endsAt } : r)),
    );
  }

  async eval(js: string): Promise<Result<unknown, DriveFailure>> {
    const gated = this.#gate("eval", [js]);
    if (gated !== undefined) return gated;
    return ok(this.#o.eval?.(js, this.#current()));
  }

  async trace(op: "start" | "stop"): Promise<Result<Artifact | undefined, DriveFailure>> {
    const gated = this.#gate("trace", [op]);
    if (gated !== undefined) return gated;
    if (op === "start") {
      if (this.#tracing) {
        return err(
          DriveFailures.make("USAGE", "a trace is already running", { hint: "stop it first" }),
        );
      }
      this.#tracing = true;
      return ok(undefined);
    }
    if (!this.#tracing) {
      return err(DriveFailures.make("USAGE", "no trace is running", { hint: "start one first" }));
    }
    const path = artifactPath(this.#o.scratch, `trace-${this.#traces + 1}`, "zip");
    if (!path.ok) return path;
    this.#traces += 1;
    this.#tracing = false;
    const a: Artifact = { kind: "trace", path: path.value, mime: "application/zip" };
    this.artifacts.push(a);
    return ok(a);
  }

  async state(): Promise<SessionState> {
    this.calls.push({ verb: "state", args: [] });
    const s = this.#current();
    return {
      kind: this.kind,
      closed: this.#closed,
      ...(s.url === undefined ? {} : { url: redactUrl(s.url) }),
      ...(s.title === undefined ? {} : { title: s.title }),
      ...(s.app === undefined ? {} : { app: s.app }),
      ...(this.#pid === undefined ? {} : { pid: this.#pid }),
      keyboardUp: s.keyboardUp === true,
      tracing: this.#tracing,
      marks: { logs: this.#logs.length, requests: this.#requests.length },
    };
  }

  async close(): Promise<TeardownReport> {
    this.calls.push({ verb: "close", args: [] });
    if (this.#closed) return { items: [], complete: true };
    this.#closed = true;
    this.#tracing = false;
    return { items: [{ what: `${this.kind} session`, outcome: "stopped" }], complete: true };
  }
}
