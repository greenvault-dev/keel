// The assistant's list of steps: the tool it writes the list with, and what the transcript says the list is.
import { z } from "zod";
import { callsTool, type InprocTool } from "./backend.ts";
import type { Transcript, TranscriptItem } from "./fold.ts";
import type { ToolCall } from "./schemas.ts";
import { isTerminalToolStatus, STEP_STATUSES, type StepStatus, StepStatusSchema } from "./sets.ts";

/** The name of the steps tool. An engine may put its server in front of it, so compare with isStepsCall. */
export const STEPS_TOOL = "write_steps";

export interface Step {
  title: string;
  status: StepStatus;
}
export const StepSchema: z.ZodType<Step> = z.object({
  title: z.string().trim().min(1),
  status: StepStatusSchema,
});
const StepsInputSchema = z.object({ steps: z.array(StepSchema) });

/**
 * A ready-made tool with which the assistant writes down the steps of a longer job and where each stands. Every
 * call holds the whole list. The list lives in the call's stored input, where `stepsOf` reads it, so the tool
 * changes nothing and is marked `read`, which every mode allows. `title` is what a person reads if an engine asks
 * about the tool.
 */
export function stepsTool(o: { title?: string } = {}): InprocTool {
  return {
    name: STEPS_TOOL,
    ...(o.title === undefined ? {} : { title: o.title }),
    description:
      "Shows the person the steps of a longer job and where each stands. Write the list before you start and again whenever a step changes. Every call replaces the whole list, so always give all steps in order. Mark the step you work on as now. Leave it out for a job of one or two steps.",
    inputSchema: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string", minLength: 1, description: "A few plain words" },
              status: { type: "string", enum: [...STEP_STATUSES] },
            },
            required: ["title", "status"],
          },
        },
      },
      required: ["steps"],
    },
    family: "read",
    run: (input) =>
      Promise.resolve(
        StepsInputSchema.safeParse(input).success
          ? { content: "The person sees the list." }
          : {
              content: `Not a list of steps. Give steps, each with a title and a status: ${STEP_STATUSES.join(", ")}.`,
              isError: true,
            },
      ),
  };
}

/** Whether a call is one of the steps tool, whatever the engine calls it. A chat shows no row for it. */
export function isStepsCall(call: ToolCall | undefined): boolean {
  return call !== undefined && callsTool(call, STEPS_TOOL);
}

const ended = (item: TranscriptItem): boolean =>
  item.final || (item.status !== undefined && isTerminalToolStatus(item.status));

/**
 * The assistant's current list of steps, or undefined when it has none. The latest call of the steps tool counts,
 * and one without a valid list or with an empty one leaves no list. A call whose input is still arriving does not
 * count yet, and the lists of subagents never do.
 *
 * The list belongs to the job and not to one answer, so it stays through a stop, a question and a new turn until
 * the assistant writes another. Only a list whose steps are all done ends when the next turn starts.
 */
export function stepsOf(t: Transcript): readonly Step[] | undefined {
  for (const entry of t.order.toReversed()) {
    const item = entry.type === "item" ? t.items.get(entry.itemId) : undefined;
    if (item === undefined || item.parentId !== undefined || !isStepsCall(item.tool)) continue;
    const steps = StepsInputSchema.safeParse(item.tool?.input).data?.steps;
    if (steps === undefined && !ended(item)) continue;
    if (!steps?.length) return undefined;
    const over = (t.lastTurn?.seq ?? 0) > item.seq && steps.every((s) => s.status === "done");
    return over ? undefined : steps;
  }
  return undefined;
}
