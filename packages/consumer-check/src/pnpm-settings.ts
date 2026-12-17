// Compares a pnpm-workspace.yaml with the supply-chain template dev-config ships
// (pnpm-settings.yaml). The template is read, never copied: every key and value it holds comes from
// the installed file. pnpm has no include, so a workspace copies the block, and this finds the drift.

import { isDeepStrictEqual } from "node:util";
import { type Document, isMap, isScalar } from "yaml";
import { isObject } from "./repo.ts";

export interface SettingsProblem {
  /** The setting's key path, for example "minimumReleaseAge" or "allowBuilds.esbuild". */
  readonly key: string;
  readonly message: string;
}

const show = (value: unknown): string => (value === undefined ? "unset" : JSON.stringify(value));

/**
 * A scalar must equal the template's. A list must hold every template item and may hold more. A map
 * must hold every template entry, compared by the same rules, and may hold more.
 */
function drift(key: string, want: unknown, got: unknown, out: SettingsProblem[]): void {
  if (Array.isArray(want)) {
    if (!Array.isArray(got)) {
      out.push({ key, message: `want a list holding ${show(want)}, got ${show(got)}` });
      return;
    }
    for (const item of want) {
      if (!got.some((g) => isDeepStrictEqual(g, item))) {
        out.push({ key, message: `missing ${show(item)}` });
      }
    }
  } else if (isObject(want)) {
    if (!isObject(got)) {
      out.push({ key, message: `want a map holding ${show(want)}, got ${show(got)}` });
      return;
    }
    for (const [name, value] of Object.entries(want))
      drift(`${key}.${name}`, value, got[name], out);
  } else if (!isDeepStrictEqual(got, want)) {
    out.push({ key, message: `want ${show(want)}, got ${show(got)}` });
  }
}

/** pnpm runs a dependency's build script only when allowBuilds says so; each decision carries its reason. */
function buildReasons(workspace: Document | undefined): SettingsProblem[] {
  const builds = workspace?.get("allowBuilds", true);
  if (!isMap(builds)) return [];
  const out: SettingsProblem[] = [];
  for (const pair of builds.items) {
    const name = isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
    const key = `allowBuilds.${name}`;
    const value = pair.value;
    if (!isScalar(value) || typeof value.value !== "boolean") {
      out.push({ key, message: "the value must be true or false" });
    }
    if (!isScalar(value) || (value.comment ?? "").trim() === "") {
      out.push({ key, message: "give the reason as a trailing comment" });
    }
  }
  return out;
}

/**
 * Every way the workspace settings differ from the template, in the template's key order, then the
 * allowBuilds entries without a boolean or a reason. Both come already parsed: the template and the
 * workspace as plain data, the workspace also as a document, whose comments hold the reasons.
 */
export function pnpmSettingsDrift(
  template: unknown,
  workspace: unknown,
  workspaceDoc: Document | undefined,
  scopes: readonly string[] = [],
): SettingsProblem[] {
  const out: SettingsProblem[] = [];
  const have = isObject(workspace) ? workspace : {};
  const settings = isObject(template) ? template : {};
  const exclusions = "minimumReleaseAgeExclude";
  const excluded = have[exclusions];
  // An explicit empty list applies the template delay even to gated packages.
  const fullDelay = Array.isArray(excluded) && excluded.length === 0;
  for (const [key, value] of Object.entries(settings)) {
    if (key === exclusions && fullDelay) continue;
    drift(key, value, have[key], out);
  }
  if (!fullDelay) {
    const required = settings[exclusions];
    for (const scope of scopes) {
      const entry = `${scope}/*`;
      if (Array.isArray(required) && required.includes(entry)) continue;
      if (!Array.isArray(excluded) || !excluded.includes(entry)) {
        out.push({ key: exclusions, message: `missing ${show(entry)}` });
      }
    }
  }
  return [...out, ...buildReasons(workspaceDoc)];
}
