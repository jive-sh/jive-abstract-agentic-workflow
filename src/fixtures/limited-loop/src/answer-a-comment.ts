import { TaskSchema } from "@jive-sh/workflow-platform";
import { Schema } from "effect";

export const commentTask = TaskSchema.make({ fields: Schema.Struct({ comment: Schema.String }), files: [] });

/** The workflow's settings; its flow is workflows/answer-a-comment.bpmn. */
export const answerAComment = {
  task: commentTask,
  endStates: ["answered", "unanswered"],
  budgets: { agents: 1, cpu: 1 },
  resources: {
    primary: { provider: "agentic", type: "generative-inference" },
    reserve: { provider: "agentic", type: "generative-inference" },
    review: { provider: "classifier", type: "classifier" },
  },
  modelGroups: {
    drafting: {
      kind: "agent",
      title: "Draft replies",
      choices: [
        { resource: "primary", model: "claude-opus-5-6" },
        { resource: "reserve", model: "claude-opus-5-6" },
      ],
    },
    checking: { kind: "decision", choices: [{ resource: "review", model: "jev" }] },
  },
} as const;
