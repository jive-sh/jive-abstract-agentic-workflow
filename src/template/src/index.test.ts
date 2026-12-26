import { expect, test } from "bun:test";
import { Effect, Option } from "effect";
import { greet } from "./index";

test("greet ends greeted and sets the greeting", () => {
  const task = { taskId: "1", fields: { name: "Ada", greeting: Option.none() }, files: [], notes: [], lastFingerprint: Option.none() };
  expect(Effect.runSync(Effect.gen(() => greet.run(task)))).toEqual({ endState: "greeted", fields: { greeting: Option.some("Hello, Ada") } });
  expect(greet).toMatchObject({ activity: { title: "Greet" }, outcomeLabels: new Map([["greeted", "Greeting written"]]) });
});
