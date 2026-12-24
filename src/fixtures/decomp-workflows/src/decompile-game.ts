import { TaskSchema } from "@jive-sh/workflow-platform";
import { Schema } from "effect";
import { functionTask, inference } from "./match-a-function";

export const programTask = TaskSchema.make({
  fields: Schema.Struct({
    functions: Schema.Array(functionTask.fields),
    builtFunctions: Schema.Array(Schema.String),
    matchedFunctions: Schema.Array(Schema.String),
    name: Schema.String,
  }),
});

export const decompileGame = {
  ...inference,
  task: programTask,
  endStates: ["every function behaves", "runs in the browser", "proven", "banked"],
  budgets: { agents: 2, cpu: 4 },
} as const;
