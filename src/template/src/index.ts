export { sampleTask } from "./sample-task";
export { sampleWorkflow } from "./sample-workflow";

/** A code step: it ends in "greeted" and sets the task's greeting. */
export const greet = {
  kind: "code",
  endStates: ["greeted"],
  run: function* (input: { readonly fields: { readonly name: string } }) {
    return { endState: "greeted" as const, fields: { greeting: `Hello, ${input.fields.name}` } };
  },
} as const;
