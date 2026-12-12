// The React binding, rendered with react-dom/server: there is no DOM in the test environment, so
// effects (the store read) do not run here; choice.test.ts covers the session behind them.
import { fakeClock } from "@keel-kit/base/testing/clock";
import { isInvariantError } from "@keel-kit/result";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { msg } from "../src/index.ts";
import {
  CopyProvider,
  type CopyProviderProps,
  useCopy,
  useFormatter,
  useLabel,
  useLocale,
} from "../src/react.ts";
import { memoryLocaleStore } from "../src/testing/locale-store.ts";
import { filesCopy, filesEs, statusCopy, statusEs } from "./support/namespaces.ts";

function Probe(): ReactNode {
  const files = useCopy(filesCopy);
  const label = useLabel();
  const locale = useLocale();
  const f = useFormatter();
  return createElement(
    "p",
    null,
    [
      locale.locale,
      String(locale.ready),
      locale.supported.join(","),
      files.t("count", { count: 2 }),
      label.text(msg(statusCopy, "working")),
      f.count(1000),
    ].join("|"),
  );
}

function render(props: Omit<CopyProviderProps, "children">): string {
  return renderToStaticMarkup(
    createElement(CopyProvider, { ...props, clock: fakeClock() }, createElement(Probe)),
  );
}

const namespaces = [filesCopy, statusCopy];

describe("CopyProvider", () => {
  it("serves a registered pack through useCopy and useLabel", () => {
    const html = render({
      namespaces,
      packs: [filesEs, statusEs],
      defaultLocale: "en",
      systemLocales: () => ["es-MX"],
    });
    expect(html).toBe("<p>es|true|en,de,es|2 archivos|Trabajando|1000</p>");
  });

  it("negotiates the system languages against the supported locales", () => {
    const html = render({ namespaces, defaultLocale: "en", systemLocales: () => ["fr", "de-AT"] });
    expect(html).toBe("<p>de|true|en,de|2 Dateien|Arbeitet|1.000</p>");
  });

  it("uses the default locale when nothing requested is supported", () => {
    const html = render({ namespaces, defaultLocale: "en", systemLocales: () => ["ja"] });
    expect(html).toBe("<p>en|true|en,de|2 files|Working|1,000</p>");
  });

  it("is not ready until a store has been read", () => {
    const html = render({
      namespaces,
      defaultLocale: "en",
      store: memoryLocaleStore({ locale: "de" }),
      systemLocales: () => ["en"],
    });
    expect(html).toContain("<p>en|false|");
  });

  it("treats an unsupported default locale as a bug", () => {
    let caught: unknown;
    try {
      render({ namespaces, defaultLocale: "fr", systemLocales: () => ["fr"] });
    } catch (e) {
      caught = e;
    }
    expect(isInvariantError(caught)).toBe(true);
  });

  it("treats a hook outside a provider as a bug", () => {
    let caught: unknown;
    try {
      renderToStaticMarkup(createElement(Probe));
    } catch (e) {
      caught = e;
    }
    expect(isInvariantError(caught)).toBe(true);
  });
});
