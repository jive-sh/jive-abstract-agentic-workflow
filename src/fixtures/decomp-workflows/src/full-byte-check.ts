import { TaskSchema } from "@jive-sh/workflow-platform";
import { Effect, Schema } from "effect";

/** One turn of the check: every field has a default, so the timer creates the task from `{}`. */
export const turnTask = TaskSchema.make({
  fields: Schema.Struct({ checkedBytes: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))) }),
});

export const fullByteCheckEveryDay = {
  task: turnTask,
  endStates: ["checked"],
  budgets: { agents: 0, cpu: 1 },
} as const;
