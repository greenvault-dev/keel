// checkSpec: every reason a backend with these capabilities must not start this spec.

import type { z } from "zod";
import { type Capabilities, type StartSpec, StartSpecSchema } from "./backend.ts";
import type { ToolCall, ToolSelector } from "./schemas.ts";
import type { Isolation } from "./sets.ts";

function restrictive(spec: StartSpec): Isolation[] {
  const out: Isolation[] = [];
  if (spec.tools !== "inherit") out.push("tools");
  if (spec.settingSources !== "inherit") out.push("settingSources");
  if (spec.plugins !== "inherit") out.push("plugins");
  if (spec.mcp !== "inherit") out.push("mcp");
  if (spec.systemPromptAppend !== undefined) out.push("systemPromptAppend");
  if (spec.env !== "inherit") out.push("env");
  if (spec.writeFence !== "none") out.push("writeFence");
  return out;
}

type Issue = z.core.$ZodIssue;

const show = (path: readonly PropertyKey[]) => `spec.${path.map(String).join(".") || "(root)"}`;

/** Issues with their full paths; a union failure reports the branch that got furthest, or every form it takes. */
function flatten(issues: readonly Issue[], base: readonly PropertyKey[] = []): string[] {
  const out: string[] = [];
  for (const issue of issues) {
    const path = [...base, ...issue.path];
    if (issue.code === "invalid_union" && issue.errors.length > 0) {
      const depth = (branch: readonly Issue[]): number =>
        Math.max(0, ...branch.map((i) => i.path.length + (i.code === "invalid_union" ? 1 : 0)));
      const best = issue.errors.reduce((a, b) => (depth(b) > depth(a) ? b : a));
      if (depth(best) > 0) {
        out.push(...flatten(best, path));
        continue;
      }
      const wanted = issue.errors.flat().map((i) => i.message.replace("Invalid input: ", ""));
      out.push(`${show(path)}: Invalid input: ${[...new Set(wanted)].join(" or ")}`);
      continue;
    }
    out.push(`${show(path)}: ${issue.message}`);
  }
  return out;
}

/**
 * Every problem at once, as text; `[]` means the spec is acceptable. A malformed spec reports only its
 * schema problems. Otherwise: each restrictive isolation value whose field `caps.isolation` does not list,
 * an MCP transport outside `caps.mcpTransports`, a limit outside `caps.limits`, a minted handle without
 * `caps.mintHandle`, a hostPolicy without `caps.hostPolicy`, a fork without `caps.fork` or without `resume`, and a handle beside `resume` without
 * `fork` (a resumed session keeps its own handle).
 */
export function checkSpec(spec: StartSpec, caps: Capabilities): readonly string[] {
  const parsed = StartSpecSchema.safeParse(spec);
  if (!parsed.success) return flatten(parsed.error.issues);
  const s = parsed.data;
  const problems: string[] = [];
  for (const field of restrictive(s))
    if (!caps.isolation.includes(field))
      problems.push(
        `${field}: a restrictive value is not proven by this backend (capabilities.isolation does not list ${field}` +
          (field === "mcp" ? "; strict MCP servers, in-process tools included, need it)" : ")"),
      );
  if (s.mcp !== "inherit")
    for (const [name, server] of Object.entries(s.mcp.strict))
      if (!caps.mcpTransports.includes(server.transport))
        problems.push(`mcp.${name}: transport ${server.transport} is not supported`);
  if (s.limits?.maxTurns !== undefined && !caps.limits.includes("maxTurns"))
    problems.push("limits.maxTurns: this backend does not enforce it");
  if (s.hostPolicy === true && caps.hostPolicy === undefined)
    problems.push("hostPolicy: this backend's engine decides about some tools by itself");
  if (s.handle !== undefined && !caps.mintHandle)
    problems.push("handle: this backend cannot mint a handle");
  if (s.fork === true && !caps.fork) problems.push("fork: this backend cannot fork");
  if (s.fork === true && s.resume === undefined) problems.push("fork: needs resume");
  if (s.handle !== undefined && s.resume !== undefined && s.fork !== true)
    problems.push("handle: a resumed session keeps its handle; set fork to mint a new one");
  return problems;
}

/** Both session and turn selectors narrow the catalog. A denial always wins. */
export function permitsTool(
  spec: StartSpec["tools"],
  { name, family, server }: Pick<ToolCall, "name" | "family" | "server">,
): boolean {
  if (spec === "inherit") return true;
  const matches = (x: ToolSelector) =>
    "name" in x ? x.name === name : "family" in x ? x.family === family : x.mcpServer === server;
  return spec.only.allow.some(matches) && !spec.only.deny?.some(matches);
}
