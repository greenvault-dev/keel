// The grammar's round-trip table: every written form, its value and its canonical spelling. Any reader
// of the grammar (the CLI, a script helper) checks itself against the same rows.
import type { Condition, Locator } from "../model.ts";

export interface GrammarRow<T> {
  /** As written. */
  readonly text: string;
  readonly value: T;
  /** The canonical spelling when it differs from `text`. */
  readonly canonical?: string;
}

export interface GrammarTable {
  readonly locators: readonly GrammarRow<Locator>[];
  readonly conditions: readonly GrammarRow<Condition>[];
  /** Locators refused with USAGE whatever the options. */
  readonly refusedLocators: readonly string[];
  /** Conditions refused with USAGE. */
  readonly refusedConditions: readonly string[];
}

export const grammarTable: GrammarTable = {
  locators: [
    { text: "css=#save", value: { by: "css", selector: "#save" } },
    { text: "css=form > button.primary", value: { by: "css", selector: "form > button.primary" } },
    { text: "css=a[href=x]", value: { by: "css", selector: "a[href=x]" } },
    { text: "role=button", value: { by: "role", role: "button" } },
    {
      text: "role=button:Save changes",
      value: { by: "role", role: "button", name: "Save changes" },
    },
    { text: "role=link:a:b", value: { by: "role", role: "link", name: "a:b" } },
    { text: "text=Welcome", value: { by: "text", text: "Welcome" } },
    { text: "text=a = b", value: { by: "text", text: "a = b" } },
    { text: 'text="quoted"', value: { by: "text", text: '"quoted"' } },
    { text: "text-is=Welcome back", value: { by: "text", text: "Welcome back", exact: true } },
    { text: "label=Email", value: { by: "label", label: "Email" } },
    { text: "id=submit", value: { by: "id", id: "submit" } },
    { text: "css:10,20", value: { by: "point", at: { unit: "css", x: 10, y: 20 } } },
    { text: "pt:0.5,-3", value: { by: "point", at: { unit: "pt", x: 0.5, y: -3 } } },
    {
      text: "css:10.50,2",
      value: { by: "point", at: { unit: "css", x: 10.5, y: 2 } },
      canonical: "css:10.5,2",
    },
    {
      text: "css:1e3,2",
      value: { by: "point", at: { unit: "css", x: 1000, y: 2 } },
      canonical: "css:1000,2",
    },
    {
      text: "pt:1e+21,0.30000000000000004",
      value: { by: "point", at: { unit: "pt", x: 1e21, y: 0.1 + 0.2 } },
    },
    { text: "pt:-0,5e-7", value: { by: "point", at: { unit: "pt", x: -0, y: 5e-7 } } },
  ],
  conditions: [
    {
      text: "visible=css=#toast",
      value: { kind: "visible", at: { by: "css", selector: "#toast" } },
    },
    { text: "hidden=text=Loading", value: { kind: "hidden", at: { by: "text", text: "Loading" } } },
    {
      text: "visible=pt:5,6",
      value: { kind: "visible", at: { by: "point", at: { unit: "pt", x: 5, y: 6 } } },
    },
    { text: "text=Saved", value: { kind: "text", text: "Saved" } },
    { text: "url=*/done?x=1", value: { kind: "url", pattern: "*/done?x=1" } },
    { text: "url=/settings", value: { kind: "url", pattern: "/settings" } },
    { text: "js=window.ready === true", value: { kind: "js", expr: "window.ready === true" } },
    { text: "frontmost=com.example.app", value: { kind: "frontmost", app: "com.example.app" } },
    { text: "keyboard=up", value: { kind: "keyboard", up: true } },
    { text: "keyboard=down", value: { kind: "keyboard", up: false } },
    { text: "quiet=500", value: { kind: "quiet", quietMs: 500 } },
  ],
  refusedLocators: [
    "",
    "save",
    "css=",
    "css:.btn",
    "css:.5,2",
    "css:+1,2",
    "css: 1,2",
    "css:1.,2",
    "px:1,2",
    "pt:1",
    "pt:1,2,3",
    "pt:1e,2",
    "css:1e999,1",
    "role=",
    "role=:Save",
    "role=button:",
    "role=two words",
    "xpath=//a",
    "10;20",
  ],
  refusedConditions: [
    "",
    "visible",
    "visible=",
    "visible=nope",
    "keyboard=sideways",
    "quiet=0",
    "quiet=1.5",
    "quiet=-5",
    "sleep=500",
  ],
};
