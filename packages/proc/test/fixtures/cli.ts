// A CLI call that starts a supervised session: it launches `sleep 30` and prints the pids as one JSON
// line. Mode "stay" then waits (so a test can kill it), mode "disarm" disarms and exits.
import { Supervisor } from "../../src/supervisor.ts";

const [stateDir = "", session = "", mode = "stay", ownerPid = String(process.pid)] =
  process.argv.slice(2);
const started = await Supervisor.start({
  session,
  stateDir,
  deps: { types: ["thing"], ownerPid: Number(ownerPid), tickMs: 50, graceMs: 200 },
});
if (!started.ok) {
  process.stdout.write(`${JSON.stringify({ error: started.error.kind })}\n`);
  process.exit(1);
}
const sup = started.value;
const launched = await sup.launch({ name: "sleeper", cmd: "sleep", args: ["30"], env: {} });
if (!launched.ok) process.exit(1);
process.stdout.write(`${JSON.stringify({ supervisor: sup.pid, pid: launched.value.pid })}\n`);
if (mode === "disarm") {
  await sup.disarm();
  sup.detach();
} else {
  setInterval(() => {}, 1000);
}
