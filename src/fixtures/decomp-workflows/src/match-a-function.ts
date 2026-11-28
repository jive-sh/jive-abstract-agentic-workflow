import { Schema } from "effect";

// Shaped like @jive-sh/workflow-platform's TaskSchema and workflow settings; that version isn't published yet.
export const functionTask = {
  fields: Schema.Struct({ address: Schema.String, source: Schema.String }),
  files: ["source.c"],
};

export const matchAFunction = {
  task: functionTask,
  endStates: ["behaves", "no progress"],
  budgets: { agents: 4, cpu: 8 },
} as const;
