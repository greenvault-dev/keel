import { fakeClock } from "@keel-kit/base/testing/clock";
import {
  type Contract,
  type ContractCase,
  defineContract,
  runContract,
  type VitestApi,
} from "@keel-kit/contract-kit";
import type { Formatter } from "@keel-kit/copy";
import { calibration } from "@keel-kit/motion";
import { fakeScheduler } from "@keel-kit/motion/testing/frame-scheduler";
import { recordingHaptics } from "@keel-kit/motion/testing/haptics";
import type { Theme } from "@keel-kit/theme";
import {
  CONTRACTS,
  HIT_MIN,
  memoryScrollMemory,
  NOTICE_MS,
  type PrimitiveId,
  type PrimitiveProps,
  recipeAttributes,
  type UiRegistry,
} from "@keel-kit/ui-contracts";
import { SPECIMEN_NOW, SPECIMENS } from "@keel-kit/ui-contracts/specimens";
import type {
  AccessibleNode,
  HarnessContext,
  PointerTrace,
  RenderedSpecimen,
  RendererHarness,
} from "@keel-kit/ui-contracts/testing/harness";
import { fakeMaterialHost } from "@keel-kit/ui-contracts/testing/material-host";
import { fakePreferenceSource } from "@keel-kit/ui-contracts/testing/preference-source";
import { fakeViewport } from "@keel-kit/ui-contracts/testing/viewport";

export type { AccessibleNode, HarnessContext, PointerTrace, RenderedSpecimen, RendererHarness };

export interface RendererSuiteOptions<R extends UiRegistry> {
  themes: readonly Theme[];
  registry: R;
  formatter: Formatter;
  only?: readonly PrimitiveId[];
}
export function createHarnessFakes(): Omit<
  HarnessContext,
  "themeId" | "mode" | "form" | "pointer" | "formatter"
> {
  return {
    scheduler: fakeScheduler(),
    clock: fakeClock({ now: SPECIMEN_NOW }),
    prefs: fakePreferenceSource(),
    viewport: fakeViewport(),
    materials: fakeMaterialHost(),
    haptics: recordingHaptics(),
    scrollMemory: memoryScrollMemory(),
  };
}
function drag(x: number, y: number, t = 300): PointerTrace {
  return [
    { type: "down", x: 0, y: 0, t: 0 },
    { type: "move", x: x / 2, y: y / 2, t: t / 2 },
    { type: "move", x, y, t },
    { type: "up", x, y, t: t + 1 },
  ];
}
export const TRACES: Readonly<
  Record<
    | "swipeCommit"
    | "swipeRest"
    | "swipeFling"
    | "swipeDisarm"
    | "swipeConfirmEdge"
    | "sheetUp"
    | "sheetFlingDown"
    | "sheetDismiss"
    | "longPress"
    | "pressCancel",
    PointerTrace
  >
> = {
  swipeCommit: drag(-285, 0),
  swipeRest: drag(-100, 0),
  swipeFling: drag(-155, 0, 45),
  swipeDisarm: [
    ...drag(-285, 0).slice(0, -1),
    { type: "move", x: -100, y: 0, t: 600 },
    { type: "up", x: -100, y: 0, t: 800 },
  ],
  swipeConfirmEdge: drag(-320, 0),
  sheetUp: drag(0, -150, 60),
  sheetFlingDown: drag(0, 120, 42),
  sheetDismiss: drag(0, 650),
  longPress: [
    { type: "down", x: 0, y: 0, t: 0 },
    { type: "up", x: 0, y: 0, t: calibration.LONG_PRESS_MS + 1 },
  ],
  pressCancel: [
    { type: "down", x: 0, y: 0, t: 0 },
    { type: "cancel", x: 0, y: 0, t: 24 },
  ],
};
export function rendererContract<R extends UiRegistry>(
  o: RendererSuiteOptions<R>,
): Contract<RendererHarness<R>> {
  const first = o.themes[0];
  if (!first) throw new Error("Provide at least one theme");
  const context = (theme = first, phone = true): HarnessContext => ({
    ...createHarnessFakes(),
    themeId: theme.id,
    mode: phone ? "light" : "dark",
    pointer: phone ? "coarse" : "fine",
    form: phone ? "phone" : "desktop",
    formatter: o.formatter,
  });
  const includes = (id: PrimitiveId) => !o.only || o.only.includes(id);
  const cases: ContractCase<RendererHarness<R>>[] = [];
  for (const s of SPECIMENS) {
    if (!includes(s.id)) continue;
    cases.push({
      name: s.name,
      async run(h, c) {
        let tree: AccessibleNode | undefined;
        for (const theme of o.themes) {
          const ctx = context(theme, s.state === "sheeted" || (s.id !== "peek" && s.size !== "sm"));
          // A locked confirmation cannot dismiss. Exercise its transient states with dismissal enabled.
          const props =
            s.id === "sheet" && (s.state === "minimized" || s.state === "dismissing")
              ? { ...s.props, dismissible: true }
              : s.id === "virtual-list"
                ? { ...s.props, items: Array.from({ length: 30 }, (_, i) => String(i)) }
                : s.props;
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- registry keys in these specimens come from SAMPLE_REGISTRY
          const r = await h.render(s.id, props as unknown as PrimitiveProps<R>[typeof s.id], ctx);
          try {
            await r.drive(s.state);
            const a = r.attributes(
              (s.id === "tabs" || s.id === "segmented") && s.state === "selected"
                ? "selected"
                : s.id === "tabs" && s.state === "disabled"
                  ? "disabled"
                  : undefined,
            );
            c.equal(a["data-state"], s.state, s.name);
            for (const [k, v] of Object.entries(recipeAttributes(s.id, theme.recipes[s.id])))
              c.equal(r.attributes()[k], v, k);
            const node = r.a11y();
            if (tree) c.equal(node, tree, "theme parity");
            tree = node;
            const roles: readonly string[] = CONTRACTS[s.id].roles;
            if (roles.length && !roles.includes("none") && s.state !== "closed")
              c.equal(roles.includes(node.role ?? ""), true, "role " + node.role);
            if (
              [
                "button",
                "switch",
                "checkbox",
                "key",
                "chip",
                "row",
                "field",
                "link",
                "composer",
                "file-drop",
              ].includes(s.id)
            ) {
              c.equal(node.name.trim().length > 0, true, "accessible name");
              const b = r.box();
              c.equal(
                Math.min(b.w, b.h) >= HIT_MIN[ctx.pointer],
                true,
                "hit box " + b.w + " × " + b.h,
              );
            }
          } finally {
            r.unmount();
          }
        }
      },
    });
  }
  for (const [name, trace] of Object.entries(TRACES)) {
    const id = name.startsWith("swipe") ? "row" : name.startsWith("sheet") ? "sheet" : "press";
    if (!includes(id)) continue;
    cases.push({
      name,
      async run(h, c) {
        const s = SPECIMENS.find(
          (x) =>
            x.id === id &&
            x.state === "rest" &&
            (id !== "row" || x.variant === (name === "swipeConfirmEdge" ? "draft" : "item")),
        );
        if (!s) throw new Error("Missing trace specimen");
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- these traces use SAMPLE_REGISTRY actions
        const r = await h.render(id, s.props as unknown as PrimitiveProps<R>[typeof id], context());
        c.onCleanup(() => r.unmount());
        await r.pointer(trace, id === "sheet" ? "handle" : undefined);
        const events = r.events().map((e) => e.name);
        if (id === "row")
          c.equal(events.includes("action"), name === "swipeCommit" || name === "swipeFling", name);
        else
          c.equal(
            events.includes(
              id === "press"
                ? name === "longPress"
                  ? "long-press"
                  : "cancel"
                : name === "sheetUp"
                  ? "detent"
                  : "dismiss",
            ),
            true,
            events.join(","),
          );
      },
    });
  }
  if (includes("sheet"))
    for (const locked of [false, true])
      cases.push({
        name: "ranked layers " + (locked ? "locked" : "dismissible"),
        async run(h, c) {
          const base = { open: true, initialFocus: "content", children: null } as const;
          const r = await h.renderStack(
            [
              { ...base, kind: "confirm", title: { data: "Confirm" }, dismissible: !locked },
              { ...base, kind: "modal", title: { data: "Below" } },
            ],
            context(),
          );
          c.onCleanup(() => r.unmount());
          c.equal(r.a11y().name, "Confirm");
          await r.key("Escape");
          c.equal(r.events().filter((e) => e.name === "dismiss").length, locked ? 0 : 1);
          await r.outside();
          if (locked) c.equal(r.events(), []);
        },
      });
  if (includes("virtual-list"))
    cases.push({
      name: "stable list anchors",
      async run(h, c) {
        const r = await h.render(
          "virtual-list",
          {
            label: { data: "History" },
            items: Array.from({ length: 2000 }, (_, i) => String(i)),
            itemKey: String,
            renderItem: String,
            anchor: "end",
            host: "self",
          },
          context(),
        );
        c.onCleanup(() => r.unmount());
        for (const operation of ["append", "resize", "resize-away", "prepend", "repin"] as const)
          c.equal(await r.drift?.(operation), 0, operation);
      },
    });
  if (includes("tabs"))
    cases.push({
      name: "roving skips disabled tabs and wraps",
      async run(h, c) {
        const r = await h.render(
          "tabs",
          {
            label: { data: "Documents" },
            tabs: [
              { id: "one", label: { data: "One" } },
              { id: "two", label: { data: "Two" }, disabled: true },
              { id: "three", label: { data: "Three" } },
            ],
            value: "one",
            onChange() {},
          },
          context(),
        );
        c.onCleanup(() => r.unmount());
        await r.press("selected");
        await r.key("ArrowRight");
        c.equal(r.events().at(-1), { name: "change", payload: "three" });
        await r.key("ArrowRight");
        c.equal(r.events().at(-1), { name: "change", payload: "one" });
      },
    });
  if (includes("composer"))
    for (const phone of [true, false])
      cases.push({
        name: phone ? "touch Return writes a line" : "hardware Return sends the draft",
        async run(h, c) {
          const r = await h.render(
            "composer",
            {
              label: { data: "Message" },
              value: "Ready",
              sendKey: "return",
              onChange() {},
              onSend() {},
            },
            context(first, phone),
          );
          c.onCleanup(() => r.unmount());
          await r.press("draft");
          await r.key("Enter");
          c.equal(
            r.events().filter((x) => x.name === "send"),
            phone ? [] : [{ name: "send", payload: "Ready" }],
          );
        },
      });
  if (includes("notice"))
    cases.push({
      name: "toast timeout reports its reason",
      async run(h, c) {
        const ctx = context(),
          r = await h.render(
            "notice",
            { placement: "toast", message: { data: "Saved" }, onDismiss() {} },
            ctx,
          );
        c.onCleanup(() => r.unmount());
        await ctx.clock.advance(NOTICE_MS.standard - 1);
        c.equal(r.events(), []);
        await ctx.clock.advance(1);
        c.equal(r.events(), [{ name: "timeout", payload: "timeout" }]);
      },
    });
  if (includes("button"))
    for (const disabled of [true, false])
      cases.push({
        name: disabled ? "disabled control blocks activation" : "activation reaches its owner once",
        async run(h, c) {
          const r = await h.render(
            "button",
            { label: { data: "Save" }, disabled, onPress() {} },
            context(),
          );
          c.onCleanup(() => r.unmount());
          await r.press();
          c.equal(r.events(), disabled ? [] : [{ name: "press" }]);
        },
      });
  return defineContract("renderer", cases);
}
export function describeRendererConformance<R extends UiRegistry>(
  make: () => RendererHarness<R>,
  api: VitestApi,
  o: RendererSuiteOptions<R>,
): void {
  runContract(rendererContract(o), make, api);
}
