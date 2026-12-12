// What a CI event adds to the scan: the commit range and, for a pull request, its title, body and head branch.
// Part of the dependency-free leak layer.

export interface EventInputs {
  readonly range?: string;
  readonly meta: Readonly<Record<string, string>>;
}

export type EventFailure = "unusable";

const SHA = /^[0-9a-f]{40,64}$/;

function field(value: unknown, ...keys: readonly string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) return undefined;
    const next: unknown = Reflect.get(current, key);
    current = next;
  }
  return current;
}

const stringField = (value: unknown): string => (typeof value === "string" ? value : "");

/** "<base>..<head>" when both are full commit ids; undefined otherwise. */
function commitRange(base: unknown, head: unknown): string | undefined {
  return typeof base === "string" && SHA.test(base) && typeof head === "string" && SHA.test(head)
    ? `${base}..${head}`
    : undefined;
}

/**
 * Inputs from the Actions event payload. `pull_request` (and `pull_request_target`) gives base.sha..head.sha and
 * the title, body and head branch; `merge_group` gives base_sha..head_sha and no texts, because the queue commit's
 * message carries the squash title. Any other event adds nothing. A payload without usable commit ids is
 * `unusable`.
 */
export function eventInputs(
  eventName: string | undefined,
  payload: unknown,
): EventInputs | EventFailure {
  if (eventName === "pull_request" || eventName === "pull_request_target") {
    const pr = field(payload, "pull_request");
    const commits = commitRange(field(pr, "base", "sha"), field(pr, "head", "sha"));
    if (commits === undefined) return "unusable";
    return {
      range: commits,
      meta: {
        "pr-title": stringField(field(pr, "title")),
        "pr-body": stringField(field(pr, "body")),
        "pr-branch": stringField(field(pr, "head", "ref")),
      },
    };
  }
  if (eventName === "merge_group") {
    const group = field(payload, "merge_group");
    const commits = commitRange(field(group, "base_sha"), field(group, "head_sha"));
    return commits === undefined ? "unusable" : { range: commits, meta: {} };
  }
  return { meta: {} };
}
