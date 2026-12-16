import { msg } from "@keel-kit/copy";
import type { PrimitiveComponents, UiRegistry } from "@keel-kit/ui-contracts";
import { type JSX, type ReactNode, useState } from "react";
import { type ClientHealth, type Delivery, healthCopy } from "./index.ts";
export function createDiagnostics<R extends UiRegistry, B extends string>({
  ui,
  health,
}: {
  ui: PrimitiveComponents<R, ReactNode>;
  health: ClientHealth<B>;
}): { DiagnosticsSection(): JSX.Element } {
  function DiagnosticsSection() {
    const [note, setNote] = useState(""),
      [status, setStatus] = useState<Delivery | "sending">();
    async function send() {
      setStatus("sending");
      const outcome = await health
        .report({ kind: "user", code: "problem", note })
        .catch(() => "skipped" as const);
      setStatus(outcome);
      if (outcome !== "skipped") setNote("");
    }
    return (
      <ui.Stack gap={4}>
        <ui.Text role="title2" text={msg(healthCopy, "title")} />
        <ui.Field kind="multiline" label={msg(healthCopy, "note")} value={note} onInput={setNote} />
        <ui.Button
          variant="primary"
          label={msg(healthCopy, "report")}
          disabled={status === "sending"}
          onPress={() => void send()}
        />
        {status && <ui.Notice placement="inline" message={msg(healthCopy, status)} />}
        <ui.Text role="headline" text={msg(healthCopy, "recent")} />
        {health.recent().map((r) => (
          <ui.Inline key={r.at + r.code}>
            <ui.Text text={{ data: r.code }} />
            <ui.Text text={msg(healthCopy, r.status)} />
          </ui.Inline>
        ))}
      </ui.Stack>
    );
  }
  return { DiagnosticsSection };
}
