import { TaskSchema } from "@jive-sh/workflow-platform";
import { Schema } from "effect";

export const functionTask = TaskSchema.make({
  fields: Schema.Struct({ address: Schema.String, source: Schema.String }),
  files: ["source.c"],
});

export const matchAFunction = {
  task: functionTask,
  endStates: ["behaves", "no progress"],
  budgets: { agents: 4, cpu: 8 },
} as const;
