import { Effect, Schema } from "effect";

// Shaped like @jive-sh/workflow-platform's TaskSchema and workflow settings; that version isn't published yet.
/** One turn of the check: every field has a default, so the timer creates the task from `{}`. */
export const turnTask = {
  fields: Schema.Struct({ checkedBytes: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))) }),
  files: [],
};

export const fullByteCheckEveryDay = {
  task: turnTask,
  endStates: ["checked"],
  budgets: { agents: 0, cpu: 1 },
} as const;
