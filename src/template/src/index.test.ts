import { expect, test } from "bun:test";
import { Option } from "effect";
import { greet } from "./index";

test("greet ends greeted and sets the greeting", () => {
  const task = { taskId: "1", fields: { name: "Ada" }, files: [], notes: [], lastFingerprint: Option.none() };
  expect(greet.run(task).next().value).toEqual({ endState: "greeted", fields: { greeting: "Hello, Ada" } });
  expect(greet.activity?.title).toBe("Greet");
  expect(greet.outcomeLabels?.get("greeted")).toBe("Greeting written");
});
