import type { ExecOutput } from "@keel-kit/proc";
import { ok } from "@keel-kit/result";
import type { GuiLauncher, GuiOptions } from "../build.ts";
import type { Answer } from "../core.ts";
export class FakeGuiLauncher implements GuiLauncher {
  calls: { cmd: string; args: string[]; options: GuiOptions }[] = [];
  lines: string[] = [];
  code: number = 0;
  async run(cmd: string, args: string[], options: GuiOptions): Promise<Answer<ExecOutput>> {
    this.calls.push({ cmd, args, options });
    const aborted = this.lines.some((l) => options.onLine(l) === "abort");
    return ok({ code: aborted ? 1 : this.code, stdout: this.lines.join("\n"), stderr: "" });
  }
}
