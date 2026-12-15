import { ACTIVATE, IDENTITY } from "../protocol.ts";
export interface WorkerContainerFake {
  container: ServiceWorkerContainer;
  offer(build: string): void;
  control(): void;
  redundant(): void;
  requested: string[];
}
export function fakeWorkerContainer(auto = false): WorkerContainerFake {
  const bus = new EventTarget(),
    requested: string[] = [];
  let waiting: ServiceWorker | null = null,
    controller: ServiceWorker | null = null;
  const registration = {
    get waiting() {
      return waiting;
    },
    async update() {},
  };
  const container = Object.defineProperties(bus, {
    controller: { get: () => controller },
    register: { value: async () => registration },
  }) as ServiceWorkerContainer;
  function control() {
    controller = waiting;
    waiting = null;
    bus.dispatchEvent(new Event("controllerchange"));
  }
  return {
    container,
    requested,
    control,
    offer(build) {
      let state = "installed";
      const worker = Object.assign(new EventTarget(), {
        postMessage(m: { type: string; target?: string }, ports?: MessagePort[]) {
          if (m.type === IDENTITY) ports?.[0]?.postMessage(build);
          if (m.type === ACTIVATE && m.target === build) {
            requested.push(build);
            if (auto) control();
          }
        },
      });
      waiting = Object.defineProperty(worker, "state", {
        get: () => state,
        set: (s: string) => {
          state = s;
        },
      }) as unknown as ServiceWorker;
    },
    redundant() {
      if (waiting) {
        Reflect.set(waiting, "state", "redundant");
        waiting.dispatchEvent(new Event("statechange"));
      }
    },
  };
}
