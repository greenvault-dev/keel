import {
  type Condition,
  DEFAULT_TIMEOUT_MS,
  type Driver,
  type Locator,
  locatorOptionsFor,
  parseCondition,
  parseLocator,
  parsePoint,
  TYPE_VIAS,
} from "@keel-kit/drive";
import { ok } from "@keel-kit/result";
import { type Answer, type Command, many, opt, usage } from "./common.ts";
export async function execute(c: Command, d: Driver): Promise<Answer> {
  const { verb, args, flags } = c;
  const [a = "", b = ""] = args;
  const options = locatorOptionsFor(d.kind);
  const timeoutMs = Number(opt(c, "timeout") ?? DEFAULT_TIMEOUT_MS[d.kind]);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) return usage("Invalid timeout");
  if (
    verb !== "open" &&
    verb !== "eval" &&
    verb !== "type" &&
    args.some((x) => /^https?:\/\//i.test(x))
  )
    return usage("Use open to navigate, or check for a one-shot");
  if (
    verb !== "measure" &&
    args.length >
      (["drag", "pinch"].includes(verb)
        ? 2
        : ["state", "tree", "logs", "requests"].includes(verb)
          ? 0
          : 1)
  )
    return usage("Unexpected arguments");
  const duration = (key: string) => Number(opt(c, key) ?? 0);
  for (const key of ["ms", "hold", "press", "since"])
    if (!Number.isSafeInteger(duration(key)) || duration(key) < 0) return usage("Invalid " + key);
  switch (verb) {
    case "state":
      return ok(await d.state());
    case "open":
      return a
        ? d.open(d.kind === "ios-device" || d.kind === "android" ? { app: a } : { url: a })
        : usage("open URL or open PACKAGE");
    case "tree":
      return d.tree();
    case "shot":
      return d.shot(args[0]);
    case "logs":
      return d.logs({ sinceMark: duration("since") });
    case "requests":
      return d.requests({ sinceMark: duration("since") });
    case "trace":
      return a === "start" || a === "stop" ? d.trace(a) : usage("trace start|stop");
    case "eval":
      return a ? d.eval(a) : usage("eval JS");
    case "key":
      return a ? d.key(a) : usage("key NAME");
    case "wait": {
      const r = parseCondition(a, options);
      return r.ok ? d.wait(r.value, { timeoutMs }) : r;
    }
    case "tap": {
      const r = parseLocator(a, options);
      return r.ok ? d.tap(r.value, { holdMs: duration("hold") }) : r;
    }
    case "type":
    case "scroll": {
      const into = opt(c, "into"),
        loc = into === undefined ? undefined : parseLocator(into, options);
      if (loc && !loc.ok) return loc;
      const target = loc ? { into: loc.value } : {};
      if (verb === "scroll") {
        const dy = Number(opt(c, "dy") ?? args[0]);
        if (!Number.isFinite(dy) && !loc) return usage("scroll DY or --into LOC");
        return d.scroll({ ...target, ...(Number.isFinite(dy) ? { dy } : {}) });
      }
      const via = TYPE_VIAS.find((x) => x === opt(c, "via"));
      if (!args.length || (flags["via"] && !via))
        return usage("type TEXT [--into LOC] [--via set|keys|runner]");
      return d.type(a, { ...target, replace: !!flags["replace"], ...(via ? { via } : {}) });
    }
    case "drag":
    case "pinch": {
      const start = parsePoint(a, options);
      if (!start.ok) return start;
      const time = flags["ms"] ? { ms: duration("ms") } : {};
      if (verb === "pinch")
        return Number.isFinite(Number(b)) && Number(b) > 0
          ? d.pinch(start.value, Number(b), time)
          : usage("pinch POINT SCALE");
      const end = parsePoint(b, options);
      return end.ok
        ? d.drag(start.value, end.value, {
            ...time,
            holdMs: duration("hold"),
            pressMs: duration("press"),
          })
        : end;
    }
    case "measure": {
      const locators: Locator[] = [],
        expect: Condition[] = [];
      for (const text of args) {
        const r = parseLocator(text, options);
        if (!r.ok) return r;
        locators.push(r.value);
      }
      for (const text of many(c, "expect")) {
        const r = parseCondition(text, options);
        if (!r.ok) return r;
        expect.push(r.value);
      }
      return locators.length || expect.length
        ? d.measure(locators, { expect })
        : usage("measure LOC...");
    }
    default:
      return usage("Unknown session command");
  }
}
