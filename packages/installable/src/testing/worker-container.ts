import { ACTIVATE, IDENTITY } from "../protocol.ts";
import type { WorkerContainer } from "../web.ts";
export interface WorkerContainerFake {
  container: WorkerContainer;
  offer(build: string): void;
  control(): void;
  redundant(): void;
  requested: string[];
}
export function fakeWorkerContainer(auto = false): WorkerContainerFake {
  const requested: string[] = [];
  class Candidate extends EventTarget {
    state: ServiceWorkerState = "installed";
    readonly build: string;
    constructor(build: string) {
      super();
      this.build = build;
    }
    postMessage(
      message: { type: string; target?: string },
      ports?: Transferable[] | StructuredSerializeOptions,
    ) {
      if (message.type === IDENTITY && Array.isArray(ports) && ports[0] instanceof MessagePort)
        ports[0].postMessage(this.build, []);
      if (message.type === ACTIVATE && message.target === this.build) {
        requested.push(this.build);
        if (auto && waiting === this) control();
      }
    }
  }
  let waiting: Candidate | null = null;
  const registration = {
    installing: null,
    get waiting() {
      return waiting;
    },
    async update() {},
  };
  class Container extends EventTarget implements WorkerContainer {
    controller: Candidate | null = null;
    async register() {
      return registration;
    }
  }
  const container = new Container();
  function control() {
    if (!waiting) return;
    waiting.state = "activated";
    container.controller = waiting;
    waiting = null;
    container.dispatchEvent(new Event("controllerchange"));
  }
  function redundant() {
    if (!waiting) return;
    waiting.state = "redundant";
    waiting.dispatchEvent(new Event("statechange"));
  }
  return {
    container,
    requested,
    control,
    offer(build) {
      redundant();
      waiting = new Candidate(build);
    },
    redundant,
  };
}
