import { expect, test } from "bun:test";
import { Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, pipe } from "effect";
import { greet } from "./index";

test("greet ends greeted and sets the greeting", () => {
  const task = {
    taskId: "1",
    fields: { name: "Ada", greeting: Option.none() },
    files: [],
    notes: [],
    lastFingerprint: Option.none(),
    maybeModelChoice: Option.none(),
    resources: {},
  };
  const returned = Effect.runSync(Effect.gen(() => greet.run(task)));
  const wanted = pipe(Workflow.outcome("greeted"), Workflow.withFields({ greeting: Option.some("Hello, Ada") }));
  expect({ endState: returned.endState, maybeFields: returned.maybeFields }).toEqual({ endState: wanted.endState, maybeFields: wanted.maybeFields });
  expect(greet).toMatchObject({ maybeActivity: Option.some({ title: "Greet" }), outcomeLabels: new Map([["greeted", "Greeting written"]]) });
});
