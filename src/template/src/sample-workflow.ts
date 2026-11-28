import { sampleTask } from "./sample-task";

/** The workflow's settings; its flow is workflows/sample-workflow.bpmn. */
export const sampleWorkflow = {
  task: sampleTask,
  endStates: ["greeted"],
  budgets: { agents: 1, cpu: 1 },
} as const;
