import type { Snapshot } from "../src/snapshot.ts";

let evidence: Snapshot["artifacts"];
export function artifact(path: string): NonNullable<Snapshot["artifacts"]>[string] | undefined {
  return evidence && Object.hasOwn(evidence, path) ? evidence[path] : undefined;
}

export async function load(): Promise<Snapshot | { message: string }> {
  try {
    const embedded = document.getElementById("snapshot");
    const result: Snapshot | { message: string } = embedded
      ? JSON.parse(embedded.textContent ?? "")
      : await (await fetch("/report.json")).json();
    if (!("message" in result)) evidence = result.artifacts;
    return result;
  } catch {
    return {
      message: "Couldn’t read the report. Check the local server or reopen a complete export.",
    };
  }
}
