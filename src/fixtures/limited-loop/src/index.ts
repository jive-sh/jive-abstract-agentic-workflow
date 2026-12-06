// Built with @jive-sh/workflow-platform's own API, so the workflow compiled from this package typechecks against it.
import { Workflow } from "@jive-sh/workflow-platform";
import { commentTask } from "./answer-a-comment";

export { answerAComment, commentTask } from "./answer-a-comment";

const step = Workflow.stepsOf(commentTask);

/** Drafts a reply to the comment. */
export const answer = step.agent({
  endStates: ["drafted"],
  run: function* () {
    return { endState: "drafted" as const };
  },
});

/** Checks the draft: it passes, goes back to Answer, or is given up on once Answer has had two more tries. */
export const checkReply = step.code({
  endStates: ["ok", "again", "givenUp"],
  run: function* () {
    return { endState: "again" as const };
  },
});
