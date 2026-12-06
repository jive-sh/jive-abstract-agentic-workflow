import { TaskSchema } from "@jive-sh/workflow-platform";
import { Schema } from "effect";

export const commentTask = TaskSchema.make({ fields: Schema.Struct({ comment: Schema.String }), files: [] });

/** The workflow's settings; its flow is workflows/answer-a-comment.bpmn. */
export const answerAComment = {
  task: commentTask,
  endStates: ["answered", "unanswered"],
  budgets: { agents: 1, cpu: 1 },
} as const;
