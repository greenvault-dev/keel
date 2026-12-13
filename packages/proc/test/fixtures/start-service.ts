// A script that starts the command in argv[2] with startService under an in-process owner and holds nothing
// else that keeps it alive. It prints the start's failure message, then the owner's cleanup report, as JSON
// lines; a start that never settles prints neither.
import { createStopperRegistry, inProcessOwner, nodeTeardownDeps } from "../../src/index.ts";
import { startService } from "../../src/service.ts";

const [cmd = "", cwd = process.cwd()] = process.argv.slice(2);
const owner = inProcessOwner(
  nodeTeardownDeps<string>({
    stoppers: createStopperRegistry<string>([]),
    saveRecord: () => Promise.resolve(),
  }),
);
try {
  const started = await startService(
    { name: "svc", cmd, args: [], cwd, env: {}, autoPort: true },
    owner,
    { timeoutMs: 5000 },
  );
  process.stdout.write(`${JSON.stringify(started.ok ? "started" : started.error.message)}\n`);
} finally {
  process.stdout.write(`${JSON.stringify((await owner.cleanup()).complete)}\n`);
}
