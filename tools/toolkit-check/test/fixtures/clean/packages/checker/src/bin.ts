import { check } from "./index.ts";

process.exitCode = check(".") ? 0 : 1;
