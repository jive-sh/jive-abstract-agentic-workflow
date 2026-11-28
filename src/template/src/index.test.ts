import { expect, test } from "bun:test";
import { greet } from "./index";

test("greet ends greeted and sets the greeting", () => {
  expect(greet.run({ fields: { name: "Ada" } }).next().value).toEqual({ endState: "greeted", fields: { greeting: "Hello, Ada" } });
});
