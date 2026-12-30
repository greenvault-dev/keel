import { SettledSchema } from "@keel-kit/agent-contract/wire";
import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import { type ChatTransport, type DraftStore, TransportFailures } from "./index.ts";
import type { ThreadSource } from "./threads.ts";
export interface ThreadSubject {
  source: ThreadSource;
  change(this: void): void;
}
export const chatTransportContract: Contract<ChatTransport> = defineContract<ChatTransport>(
  "chat-transport",
  [
    {
      name: "settles an interrupt without throwing",
      async run(t, c) {
        const r = await t.dispatch({ key: "test", command: { op: "interrupt" } });
        c.equal(
          r.ok ? SettledSchema.safeParse(r.value).success : TransportFailures.is(r.error),
          true,
        );
      },
    },
  ],
);
export function describeChatTransportConformance(make: () => ChatTransport, api: TestApi): void {
  runContract(chatTransportContract, make, api);
}

export const draftStoreContract: Contract<DraftStore> = defineContract<DraftStore>("draft-store", [
  {
    name: "isolates drafts and replaces a previous value",
    run(s, c) {
      s.save("a", { text: "first" });
      s.save("b", { text: "other" });
      s.save("a", { text: "last" });
      c.equal(s.load("a"), { text: "last" });
      c.equal(s.load("b"), { text: "other" });
    },
  },
]);
export function describeDraftStoreConformance(make: () => DraftStore, api: TestApi): void {
  runContract(draftStoreContract, make, api);
}

export const threadSourceContract: Contract<ThreadSubject> = defineContract<ThreadSubject>(
  "thread-source",
  [
    {
      name: "signals changes until cancelled",
      run({ source, change }, c) {
        let n = 0;
        const before = source.threads();
        const stop = source.subscribe(() => n++);
        change();
        c.equal(source.threads() !== before, true);
        stop();
        change();
        c.equal(n, 1);
      },
    },
  ],
);
export function describeThreadSourceConformance(make: () => ThreadSubject, api: TestApi): void {
  runContract(threadSourceContract, make, api);
}

export const ROW_GOLDENS = {
  plain_turn: [["prompt", "text", "turn:completed"]],
  tool_auto: [["prompt", "chain", "text", "turn:completed"]],
  permission_allow: [["prompt", "chain", "request:answered", "text", "turn:completed"]],
  permission_deny: [["prompt", "chain", "request:answered", "text", "turn:completed"]],
  permission_interrupt: [["prompt", "chain", "request:cancelled", "turn:interrupted"]],
  question: [["prompt", "request:answered", "text", "turn:completed"]],
  answer_validation: [["prompt", "request:answered", "text", "turn:completed"]],
  interrupt_mid_turn: [["prompt", "text", "turn:interrupted", "prompt", "text", "turn:completed"]],
  // The second message waited for the first answer, so it stands where it was read.
  send_mid_turn: [["prompt", "text", "text", "turn:completed", "prompt", "text", "turn:completed"]],
  // The message that waited went back to the draft.
  interrupt_waiting: [["prompt", "text", "turn:interrupted", "prompt", "text", "turn:completed"]],
  crash_mid_turn: [["prompt", "text", "turn:failed"]],
  resume: [["prompt", "text", "turn:completed"]],
  resume_after_idle_stop: [
    ["prompt", "text", "turn:completed"],
    ["prompt", "text", "turn:completed"],
  ],
  mint_handle: [["prompt", "text", "turn:completed"]],
  fork: [["prompt", "text", "turn:completed"]],
  configure: [[]],
  auth_required: [[]],
  isolation_rejected: [[]],
  inproc_tool: [["prompt", "chain", "text", "turn:completed"]],
  // Two calls were lost, each in a session that another one took up.
  recover_call: [
    ["prompt", "chain", "turn:interrupted"],
    ["prompt", "text", "turn:completed"],
    ["prompt", "chain", "turn:interrupted"],
    ["prompt", "text", "turn:completed"],
  ],
  per_turn_input: [
    [
      "prompt",
      "chain",
      "text",
      "turn:completed",
      "prompt",
      "chain",
      "text",
      "turn:completed",
      "prompt",
      "chain",
      "text",
      "turn:completed",
    ],
  ],
  notice_after_turn_end: [["prompt", "text", "turn:completed", "notice"]],
  history: [["prompt", "text", "turn:completed"]],
} as const;
