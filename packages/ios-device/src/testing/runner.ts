import type { A11yNode } from "@keel-kit/drive";
import { ok } from "@keel-kit/result";
import type { Answer } from "../core.ts";
import type { Runner, StartRunner } from "../runner.ts";
export class FakeRunner implements Runner {
  events: string[] = [];
  adopted: boolean = false;
  value: string = "";
  readBack?: string;
  private ready: boolean = false;
  root: A11yNode = { role: "Application" };
  app: string = "fixture";
  async status(): Promise<"ready" | "down"> {
    return this.adopted || this.ready ? "ready" : "down";
  }
  async start(_o: StartRunner): Promise<Answer<{ adopted: boolean }>> {
    this.ready = true;
    this.events.push("start");
    return ok({ adopted: this.adopted });
  }
  async stop(): Promise<Answer<void>> {
    if (!this.adopted && this.ready) {
      this.events.push("endpoint", "kill", "verify");
      this.ready = false;
    }
    return ok();
  }
  async tap(): Promise<Answer<void>> {
    this.events.push("tap");
    return ok();
  }
  async drag(): Promise<Answer<void>> {
    this.events.push("drag");
    return ok();
  }
  async pinch(): Promise<Answer<void>> {
    this.events.push("pinch");
    return ok();
  }
  async typeText(text: string, replace = false): Promise<Answer<string>> {
    this.value = (replace ? "" : this.value) + text;
    return ok(this.readBack ?? this.value);
  }
  async tree(): Promise<Answer<A11yNode>> {
    return ok(this.root);
  }
  async activate(bundle: string): Promise<Answer<void>> {
    this.app = bundle;
    return ok();
  }
  async home(): Promise<Answer<void>> {
    this.app = "";
    return ok();
  }
  async frontmost(): Promise<Answer<string>> {
    return ok(this.app);
  }
}
