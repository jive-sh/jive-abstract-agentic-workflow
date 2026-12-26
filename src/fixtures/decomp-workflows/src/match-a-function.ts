import { TaskSchema } from "@jive-sh/workflow-platform";
import { Schema } from "effect";

export const functionTask = TaskSchema.makeWithFiles({
  fields: Schema.Struct({ address: Schema.String, source: Schema.String }),
  files: ["source.c"],
});

export const inference = {
  resources: { author: { provider: "agentic", type: "generative-inference" } },
  modelGroups: { writing: { kind: "agent", choices: [{ resource: "author", model: "claude-opus-5-6" }] } },
} as const;

export const matchAFunction = {
  ...inference,
  task: functionTask,
  endStates: ["behaves", "no progress"],
  budgets: { agents: 4, cpu: 8 },
} as const;
