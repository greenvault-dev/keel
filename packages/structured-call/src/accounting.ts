import { addUsage } from "@keel-kit/agent-contract";
import {
  costOf,
  type Money,
  moneyFromUsd,
  type PriceEntry,
  worstCase,
} from "@keel-kit/model-budget";
import { err, ok, type Result } from "@keel-kit/result";
import {
  type CallerOptions,
  type CallFailure,
  CallFailures,
  type CallTotals,
  type CompletionResult,
  type RawRequest,
} from "./types.ts";

type Billing = NonNullable<CallerOptions["budget"]>;
interface Hold {
  id: string;
  account: string;
  price: PriceEntry;
  amount: Money;
  billing: Billing;
}

export async function reserve(
  billing: Billing | undefined,
  account: string | undefined,
  req: RawRequest,
  ttlMs: number,
): Promise<Result<Hold | undefined, CallFailure>> {
  if (!billing) return ok(undefined);
  const price = billing.price(req.model);
  if (!account || !price)
    return err(CallFailures.make("unavailable", "Budget requires an account and a priced model"));
  let inputChars = req.system.length + JSON.stringify(req.jsonSchema).length;
  let images = 0;
  for (const part of req.input) {
    if (part.type === "image") images++;
    else inputChars += part.text.length;
  }
  const amount = worstCase(
    price,
    { ...billing, inputChars, images, maxOutputTokens: req.maxOutputTokens },
    "USD",
  );
  const held = await billing.budget.reserve(account, amount, { ttlMs });
  if (!held.ok) return err(CallFailures.make("budget_exhausted", "Cannot reserve this attempt"));
  return ok({ billing, account, price, amount, id: held.value.holdId });
}

/** One ledger key per attempt. A completion with no billable counts consumes its reservation. */
export async function settle(
  hold: Hold | undefined,
  key: string | undefined,
  attempt: number,
  requestModel: string,
  result: CompletionResult | undefined,
  totals: CallTotals,
): Promise<void> {
  const report = result?.ok ? result.value : result?.error;
  const usage = report?.usage;
  if (usage) totals.usage = addUsage(totals.usage ?? {}, usage);
  const price =
    report?.model !== undefined && report.model !== requestModel
      ? hold?.billing.price(report.model)
      : hold?.price;
  let cost: Money | undefined;
  if (report?.costUsd !== undefined) cost = moneyFromUsd(report.costUsd);
  else if (price && usage && Object.keys(usage).some((k) => k !== "contextTokens"))
    cost = costOf(price, { usage }, "USD");
  if (hold) {
    await hold.billing.budget.settle(hold.id, {
      account: hold.account,
      key: key === undefined ? hold.id : `call:${key}:${attempt}`,
      kind: "call",
      actual: attempt === 0 ? "none" : (cost ?? "unknown"),
    });
    if (attempt !== 0) cost ??= hold.amount;
  }
  if (cost)
    totals.cost = { currency: cost.currency, micros: (totals.cost?.micros ?? 0) + cost.micros };
}
