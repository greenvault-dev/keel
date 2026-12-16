import type { RdpTransport } from "../rdp.ts";
export class FakeRdp implements RdpTransport {
  private reply: (s: string) => void = () => {};
  private done: () => void = () => {};
  closed: boolean = false;
  listen(frame: (value: string) => void, end: () => void): void {
    this.reply = frame;
    this.done = end;
    frame(JSON.stringify({ page: 1, app: "app", url: "about:blank" }));
  }
  send(frame: string): void {
    const p = JSON.parse(frame);
    if (p.page) {
      this.reply(
        JSON.stringify({
          method: "Target.targetCreated",
          params: { targetInfo: { type: "page", targetId: "test" } },
        }),
      );
      return;
    }
    const { id, params } = JSON.parse(p.params.message);
    const value = params.expression === "document.title" ? "Example" : null;
    this.reply(
      JSON.stringify({
        method: "Target.dispatchMessageFromTarget",
        params: {
          targetId: "test",
          message: JSON.stringify({ id, result: { result: { value } } }),
        },
      }),
    );
  }
  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.done();
    }
  }
}
