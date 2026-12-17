import { z } from "zod";

// Configure Zod before theme and registry imports. The loopback server forbids dynamic code.
z.config({ jitless: true });
const { mount } = await import("./main.tsx");
await mount();
