import { Workflow } from "@jive-sh/workflow-platform";
import { Option, pipe } from "effect";
import { sampleTask } from "./sample-task";

export { sampleTask };
export { sampleWorkflow } from "./sample-workflow";

/** A code step: it ends in "greeted" and sets the task's greeting. */
export const greet = Workflow.stepsOf(sampleTask).code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({ ...Workflow.ACTIVITY_DEFAULTS, title: "Greet", description: "Write a greeting using the name on the task." }),
  endStates: [{ id: "greeted", label: "Greeting written" }],
  run: function* (input) {
    return pipe(Workflow.outcome("greeted"), Workflow.withFields({ greeting: Option.some(`Hello, ${input.fields.name}`) }));
  },
});
