import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { DEFAULT_TIMEOUT_MS } from "@keel-kit/drive";
import { spawnGroup } from "@keel-kit/proc";
import { ok } from "@keel-kit/result";
import { z } from "zod";
import { type Answer, fail } from "./core.ts";

export interface RdpTransport {
  send(frame: string): void;
  listen(frame: (value: string) => void, end: () => void): void;
  close(): void;
}
export interface ProxyTarget {
  url: string;
}
const timeout = DEFAULT_TIMEOUT_MS["ios-sim"];
function bridge(socket: string): RdpTransport | undefined {
  const child = spawnGroup(
    "python3",
    ["-I", fileURLToPath(new URL("../inspector.py", import.meta.url)), socket],
    { env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" }, stdio: ["pipe", "pipe", "ignore"] },
  );
  if (!child.ok) return undefined;
  const { stdin, stdout, exited } = child.value;
  if (!stdin || !stdout) return undefined;
  const lines = createInterface({ input: stdout });
  stdin.on("error", () => lines.close());
  return {
    send(frame) {
      stdin.write(frame + "\n");
    },
    listen(frame, end) {
      lines.on("line", frame);
      lines.once("close", end);
      void exited.then(end);
    },
    close() {
      stdin.end();
      lines.close();
    },
  };
}
export function isPageTarget(target: { type?: string }): boolean {
  return target.type === "page";
}
const packetSchema = z.object({
  id: z.number().optional(),
  method: z.string().optional(),
  error: z.unknown().optional(),
  page: z.number().nullish(),
  app: z.string().optional(),
  url: z.string().nullable().optional(),
  params: z
    .object({
      targetInfo: z.object({ type: z.string(), targetId: z.string() }).optional(),
      targetId: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
  result: z
    .object({
      wasThrown: z.boolean().optional(),
      result: z.object({ value: z.unknown().optional() }).optional(),
    })
    .optional(),
});
type Packet = z.infer<typeof packetSchema>;
export class Rdp {
  private transport: RdpTransport;
  private target = "";
  private seq = 0;
  private ended = false;
  private pending = new Map<number, (packet?: Packet) => void>();
  private constructor(t: RdpTransport) {
    this.transport = t;
  }
  static async connect(o: {
    socket?: string;
    target: ProxyTarget;
    transport?: RdpTransport;
  }): Promise<Answer<Rdp>> {
    const t = o.transport ?? (o.socket ? bridge(o.socket) : undefined);
    if (!t) return fail("TOOL_MISSING", "Cannot launch inspector bridge");
    const r = new Rdp(t);
    return new Promise((resolve) => {
      let selected = false;
      const timer = setTimeout(() => r.close(), timeout);
      const end = () => {
        clearTimeout(timer);
        r.close();
        resolve(
          fail(
            "ATTACH_FAILED",
            "Inspector page unavailable",
            "Open the exact URL on this simulator and enable Web Inspector.",
          ),
        );
      };
      t.listen((line) => {
        try {
          const p = packetSchema.parse(JSON.parse(line));
          if (!selected && p.page != null && p.app && p.url === o.target.url) {
            selected = true;
            t.send(JSON.stringify({ page: p.page, app: p.app }));
            return;
          }
          const info = p.params?.targetInfo;
          if (
            selected &&
            !r.target &&
            p.method === "Target.targetCreated" &&
            info &&
            isPageTarget(info)
          ) {
            r.target = info.targetId;
            clearTimeout(timer);
            resolve(ok(r));
            return;
          }
          if (
            p.method === "Target.dispatchMessageFromTarget" &&
            p.params?.targetId === r.target &&
            p.params?.message
          ) {
            const inner = packetSchema.parse(JSON.parse(p.params.message));
            if (inner.id) r.pending.get(inner.id)?.(inner);
          } else if (p.error && p.id) r.pending.get(p.id)?.(p);
          else if (p.method === "Target.targetDestroyed" && p.params?.targetId === r.target) end();
        } catch {
          end();
        }
      }, end);
    });
  }
  async eval<T = unknown>(expression: string): Promise<Answer<T>> {
    if (this.ended) return fail("ATTACH_FAILED", "Inspector closed");
    const id = ++this.seq;
    const packet = await new Promise<Packet | undefined>((resolve) => {
      const timer = setTimeout(() => finish(), timeout);
      const finish = (p?: Packet) => {
        this.pending.delete(id);
        clearTimeout(timer);
        resolve(p);
      };
      this.pending.set(id, finish);
      try {
        this.transport.send(
          JSON.stringify({
            id,
            method: "Target.sendMessageToTarget",
            params: {
              targetId: this.target,
              message: JSON.stringify({
                id,
                method: "Runtime.evaluate",
                params: { expression, returnByValue: true },
              }),
            },
          }),
        );
      } catch {
        finish();
      }
    });
    if (!packet?.result?.result || packet.result.wasThrown || packet.error)
      return fail("ATTACH_FAILED", "Inspector evaluation failed");
    // The expression author supplies T. Inspector responses only describe the wire envelope.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return ok(packet.result.result.value as T);
  }
  close(): void {
    if (this.ended) return;
    this.ended = true;
    for (const done of this.pending.values()) done();
    this.transport.close();
  }
}
