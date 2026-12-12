// Boots like an app: loadOrExit over the process environment, then prints the mode.
import { loadOrExit } from "../../src/node.ts";
import { appEnv } from "./app-env.ts";

const loaded = loadOrExit(appEnv);
process.stdout.write(`booted ${loaded.mode} ${loaded.values.PORT}\n`);
