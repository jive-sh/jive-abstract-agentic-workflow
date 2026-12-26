// Built with @jive-sh/workflow-platform's own API, so the workflow compiled from this package typechecks against it.
import { Option } from "effect";
import { Workflow } from "@jive-sh/workflow-platform";
import { answerAComment, commentTask } from "./answer-a-comment";

export { answerAComment, commentTask } from "./answer-a-comment";

const step = Workflow.stepsWithModelsOf(commentTask, answerAComment.modelGroups);

/** Drafts a reply to the comment. */
export const answer = step.agent({
  ...Workflow.STEP_DEFAULTS,
  modelGroup: "drafting",
  maybeActivity: Option.some({ ...Workflow.ACTIVITY_DEFAULTS, title: "Draft a reply", description: "Answer the comment." }),
  endStates: [{ id: "drafted", label: "Ready for review" }],
  run: function* () {
    return Workflow.outcome("drafted");
  },
});

/** Checks the draft: it passes, goes back to Answer, or is given up on once Answer has had two more tries. */
export const checkReply = step.decision({
  ...Workflow.STEP_DEFAULTS,
  modelGroup: "checking",
  activity: {
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Check the reply",
    description: "Check the draft before posting.",
    maybeQuestion: Option.some("Can it be posted?"),
  },
  endStates: ["ok", "again", "givenUp"],
  run: function* () {
    return Workflow.outcome("again");
  },
});
