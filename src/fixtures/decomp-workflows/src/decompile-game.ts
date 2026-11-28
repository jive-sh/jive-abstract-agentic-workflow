import { Schema } from "effect";
import { functionTask } from "./match-a-function";

// Shaped like @jive-sh/workflow-platform's TaskSchema and workflow settings; that version isn't published yet.
export const programTask = {
  fields: Schema.Struct({
    functions: Schema.Array(functionTask.fields),
    builtFunctions: Schema.Array(Schema.String),
    matchedFunctions: Schema.Array(Schema.String),
    name: Schema.String,
  }),
  files: [],
};

export const decompileGame = {
  task: programTask,
  endStates: ["every function behaves", "runs in the browser", "proven", "banked"],
  budgets: { agents: 2, cpu: 4 },
} as const;
