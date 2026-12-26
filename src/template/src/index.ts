import { Workflow } from "@jive-sh/workflow-platform";
import { Option } from "effect";
import { sampleTask } from "./sample-task";

export { sampleTask };
export { sampleWorkflow } from "./sample-workflow";

/** A code step: it ends in "greeted" and sets the task's greeting. */
export const greet = Workflow.stepsOf(sampleTask).code({
  activity: { title: "Greet", description: "Write a greeting using the name on the task." },
  endStates: [{ id: "greeted", label: "Greeting written" }],
  run: function* (input) {
    return { endState: "greeted" as const, fields: { greeting: Option.some(`Hello, ${input.fields.name}`) } };
  },
});
