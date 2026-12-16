import { readFileSync, writeFileSync } from "node:fs";
import { AskLimitsSchema } from "@keel-kit/agent-contract";
import { z } from "zod";

const types = {
  json: "Json",
  strings: "string[]",
  string: "string",
  detail: '"summary" | "full"',
  manifestOrigin: '"host_per_send"',
  renameSource: '"remote" | "host"',
  thinkingDisplay: '"summarized" | "omitted" | "highlights" | null',
  nullableString: "string | null",
  nullableNumber: "number | null",
  boolean: "boolean",
};
const contract = z
  .object({
    version: z.string(),
    askLimits: AskLimitsSchema,
    control: z.record(
      z.string(),
      z.object({
        request: z.record(
          z.string(),
          z.custom<keyof typeof types>(
            (key) => typeof key === "string" && Object.hasOwn(types, key),
          ),
        ),
        replyKeys: z.array(z.string()).nullable(),
      }),
    ),
  })
  .parse(JSON.parse(readFileSync(new URL("../contract.json", import.meta.url), "utf8")));

function shape(fields: string[]): string {
  return fields.length ? "{ " + fields.join("; ") + " }" : "Record<string, never>";
}
export const generated: string = [
  "// Generated from contract.json by test/generate.ts. Rebuild at every pin change.",
  'import type { AskLimits } from "@keel-kit/agent-contract";',
  'import type { Json } from "@keel-kit/base";',
  "export const ASK_LIMITS: AskLimits = " + JSON.stringify(contract.askLimits) + ";",
  "export const CONTROL_SUBTYPES = " +
    JSON.stringify(Object.keys(contract.control)).replace("]", ",]") +
    " as const;",
  "export interface ClaudeControlMap {",
  ...Object.entries(contract.control).map(([key, { request, replyKeys }]) => {
    const req = shape(Object.entries(request).map(([name, type]) => name + ": " + types[type]));
    const res = replyKeys?.length
      ? shape(replyKeys.map((k) => JSON.stringify(k) + "?: Json"))
      : "Json";
    return "  " + key + ": { req: " + req + "; res: " + res + " };";
  }),
  "}",
  "",
].join("\n");
export const target: URL = new URL("../src/generated.ts", import.meta.url);
if (import.meta.main) writeFileSync(target, generated);
