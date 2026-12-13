// A child process for the process contract: arms the real process surface with the scenario in argv,
// reports each handled signal on stdout (synchronously, so a report survives an exit), and exits 0 when
// stdin says "end".
import { writeSync } from "node:fs";
import { processSurface } from "../../src/node.ts";
import { armScenario, type ProcessScenario } from "../../src/testing/scenario.ts";

const raw = process.argv[2];
if (raw === undefined) throw new Error("usage: process-child <scenario json>");
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- written by the test harness
const scenario = JSON.parse(raw) as ProcessScenario;
const surface = processSurface();
armScenario(surface, scenario, (sig) => writeSync(1, `${sig}\n`));
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  if (chunk.includes("end")) surface.exit(0);
});
writeSync(1, "ready\n");
