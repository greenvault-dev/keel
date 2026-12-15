import { vitestApi } from "@keel-kit/contract-kit/vitest";
import * as form from "../src/form.ts";
import * as ask from "../src/index.ts";
import * as suspend from "../src/suspend.ts";
import { describeAskConformance } from "../src/testing.ts";

describeAskConformance(() => ({ ask, form, suspend }), vitestApi);
