// The state one run shares between checks: the workspace, cached sources, and the report being built.

import {
  NUL_BYTE_RULE_ID,
  type Rule,
  SCRIPT_EXTENSION_LIST,
  type SourceFile,
  scanSources,
} from "@keel-kit/guards";
import { expectCaught } from "@keel-kit/guards/testing";
import { type ImportRef, importsOf } from "./imports.ts";
import { type PackageSources, packageSources } from "./sources.ts";
import type {
  CheckFinding,
  CheckNote,
  MapEntry,
  ToolkitCheckId,
  ToolkitReport,
} from "./vocabulary.ts";
import type { Workspace, WorkspacePackage } from "./workspace.ts";

export interface Context {
  readonly ws: Workspace;
  /** Workspace packages by short name (the first one wins when a name repeats). */
  readonly byName: ReadonlyMap<string, WorkspacePackage>;
  /** Map entries by name (the first one wins when a name repeats). */
  readonly mapByName: ReadonlyMap<string, MapEntry>;
  find(check: ToolkitCheckId, where: string, message: string): void;
  note(check: ToolkitCheckId, where: string, message: string): void;
  /** Counts what a check examined; a check that examined nothing is a finding. */
  examine(check: ToolkitCheckId, count?: number): void;
  sources(pkg: WorkspacePackage): PackageSources;
  report(checks: readonly ToolkitCheckId[]): ToolkitReport;
}

export function createContext(ws: Workspace): Context {
  const findings: CheckFinding[] = [...ws.loadFindings];
  const notes: CheckNote[] = [];
  const examined = new Map<ToolkitCheckId, number>();
  const cache = new Map<string, PackageSources>();
  const byName = new Map<string, WorkspacePackage>();
  for (const pkg of ws.packages) if (!byName.has(pkg.shortName)) byName.set(pkg.shortName, pkg);
  const mapByName = new Map<string, MapEntry>();
  for (const entry of ws.map) if (!mapByName.has(entry.name)) mapByName.set(entry.name, entry);
  return {
    ws,
    byName,
    mapByName,
    find(check, where, message) {
      findings.push({ check, where, message });
    },
    note(check, where, message) {
      notes.push({ check, where, message });
    },
    examine(check, count = 1) {
      examined.set(check, (examined.get(check) ?? 0) + count);
    },
    sources(pkg) {
      let s = cache.get(pkg.dir);
      if (s === undefined) {
        s = packageSources(ws, pkg);
        cache.set(pkg.dir, s);
      }
      return s;
    },
    report(checks) {
      const selected = new Set(checks);
      const out = findings.filter((f) => selected.has(f.check));
      for (const check of checks) {
        if ((examined.get(check) ?? 0) === 0)
          out.push({
            check,
            where: ".",
            message: "examined nothing; a check that sees nothing passes anything",
          });
      }
      return {
        findings: out,
        notes: notes.filter((n) => selected.has(n.check)),
        examined: Object.fromEntries([...examined].filter(([c]) => selected.has(c))),
      };
    },
  };
}

/** Judges one import of a file: a message when it breaks the rule, else undefined. */
export type ImportJudge = (ref: ImportRef, path: string) => string | undefined;

/** A guards rule that reports every import `judge` refuses. */
export function importRule(id: string, judge: ImportJudge): Rule {
  return {
    id,
    extensions: SCRIPT_EXTENSION_LIST,
    scan(file: SourceFile) {
      const refs = importsOf(file);
      if (!refs.ok) return [];
      return refs.value.flatMap((ref) => {
        const message = judge(ref, file.path);
        return message === undefined ? [] : [{ line: ref.line, snippet: message }];
      });
    },
  };
}

/**
 * Scans `files` of a package with an import rule through guards' scanSources. Before scanning, the same rule
 * built from `plant.judge` must catch `plant.file` (guards' expectCaught), so a rule that has gone blind fails the
 * run instead of passing it. Returns the number of imports judged.
 */
export function scanImports(o: {
  readonly ctx: Context;
  readonly check: ToolkitCheckId;
  readonly pkg: WorkspacePackage;
  readonly files: readonly string[];
  readonly judge: ImportJudge;
  readonly plant: { readonly file: SourceFile; readonly judge: ImportJudge };
}): number {
  expectCaught(importRule(o.check, o.plant.judge), o.plant.file);
  let judged = 0;
  const rule = importRule(o.check, (ref, path) => {
    judged++;
    return o.judge(ref, path);
  });
  const sources = o.ctx.sources(o.pkg);
  const files = new Map<string, string>();
  for (const path of o.files) {
    const text = sources.files.get(path);
    if (text !== undefined) files.set(path, text);
  }
  const report = scanSources({ files, rules: [rule] });
  for (const f of report.findings)
    o.ctx.find(
      o.check,
      `${o.pkg.dir}/${f.path}:${f.line}`,
      f.rule === NUL_BYTE_RULE_ID ? "NUL byte in a source file" : f.snippet,
    );
  if (report.transient)
    for (const line of report.violations.filter((v) => v.startsWith("scan failed")))
      o.ctx.find(o.check, o.pkg.dir, line);
  return judged;
}
