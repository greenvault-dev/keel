// keel's own ci.yml is the gates' conformance run: it calls node-gate and uv-gate by local path with every input
// set, and keeps the shape of a required aggregate check.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { asList, asNode, inputs, type Node, root, str } from "./workflow-files.ts";

const ci = asNode(parse(readFileSync(`${root}.github/workflows/ci.yml`, "utf8")));
const ciJobs = Object.entries(asNode(ci["jobs"])).map(([id, j]): [string, Node] => [id, asNode(j)]);
const ciJob = (id: string): Node => ciJobs.find(([j]) => j === id)?.[1] ?? {};
const byText = (a: string, b: string): number => a.localeCompare(b);

describe("keel's ci.yml", () => {
  it.each([
    ["node", "node-gate.yml"],
    ["python", "uv-gate.yml"],
  ] as const)("job %s calls %s by local path with every input set", (id, file) => {
    const call = ciJob(id);
    expect(call["uses"]).toBe(`./.github/workflows/${file}`);
    expect(Object.keys(asNode(call["with"])).toSorted(byText)).toEqual(
      Object.keys(inputs(file)).toSorted(byText),
    );
    // The leak terms reach only the leak job.
    expect(call).not.toHaveProperty("secrets");
  });

  it("reports the required check gate on pull requests and in the merge queue, with no path filter", () => {
    const on = asNode(ci["on"]);
    expect(Object.keys(on).toSorted(byText)).toEqual(["merge_group", "pull_request", "push"]);
    for (const trigger of Object.values(on)) {
      expect(asNode(trigger)).not.toHaveProperty("paths");
      expect(asNode(trigger)).not.toHaveProperty("paths-ignore");
    }
    expect(ci["permissions"]).toEqual({ contents: "read" });
  });

  it("only gate has an if:, and it needs every other job", () => {
    const gate = ciJob("gate");
    expect(gate["if"]).toBe("always()");
    const others = ciJobs.filter(([id]) => id !== "gate");
    expect(others.filter(([, j]) => "if" in j).map(([id]) => id)).toEqual([]);
    expect(asList(gate["needs"]).map(str).toSorted(byText)).toEqual(
      others.map(([id]) => id).toSorted(byText),
    );
  });

  it("narrows a pull request to the changed packages in the check and on every floor, and no other run", () => {
    const w = asNode(ciJob("node")["with"]);
    const scope = "${{ github.event_name == 'pull_request' && '--changed --base HEAD^1' || '' }}";
    expect(str(w["scripts"]).split("\n")[0]).toBe(`check ${scope}`);
    expect(str(w["floor-scripts"]).trim()).toBe(`check --step test ${scope}`);
    expect(str(w["scripts"])).toContain("changeset:status");
    expect(w["fetch-depth"]).toBe(2);
  });

  it("exercises the inputs beyond their defaults", () => {
    const w = asNode(ciJob("node")["with"]);
    expect(
      str(w["scripts"])
        .split("\n")
        .some((l) => l.startsWith("$ ")),
    ).toBe(true);
    expect(w["postgres-db"]).not.toBe("postgres");
    expect(str(w["postgres-env"])).toContain(`:${str(w["postgres-password"])}@`);
    expect(str(w["postgres-env"])).toContain(`/${str(w["postgres-db"])}\n`);
    expect(w["squawk-scope"]).toBe("changed");
    const images = asList(JSON.parse(str(w["image-smoke"]))).map(asNode);
    // Two targets of one file share a stage; runs and docker-args at entry and run level.
    expect(new Set(images.map((i) => `${str(i["file"])} ${str(i["context"])}`)).size).toBe(1);
    expect(images.length).toBeGreaterThan(1);
    const runs = asList(images[0]?.["runs"]).map(asNode);
    expect(asList(images[0]?.["docker-args"]).length).toBeGreaterThan(0);
    expect(runs.some((r) => asList(r["docker-args"]).length > 0)).toBe(true);
    const py = asNode(ciJob("python")["with"]);
    expect(
      str(py["db-setup"])
        .split("\n")
        .some((l) => l.startsWith("$ ")),
    ).toBe(true);
    expect(str(py["postgres-env"])).toContain(`/${str(py["postgres-db"])}\n`);
  });

  it("every step job checks out without persisted credentials", () => {
    for (const [id, j] of ciJobs)
      for (const s of asList(j["steps"]).map(asNode))
        if (str(s["uses"]).startsWith("actions/checkout@"))
          expect(asNode(s["with"])["persist-credentials"], id).toBe(false);
  });
});
