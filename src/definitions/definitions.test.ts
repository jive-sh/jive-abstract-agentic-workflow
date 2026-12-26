import { describe, expect, test } from "bun:test";
import { TaskSchema, Workflow } from "@jive-sh/workflow-platform";
import { Option, Schema } from "effect";
import { decodeExportedValue } from "./definitions";

const task = { fields: Schema.Struct({ names: Schema.Array(Schema.String), count: Schema.Number }), files: [] };
const settings = { task, endStates: ["done"], budgets: { agents: 0, cpu: 1 } };
const run = function* () {
  return Workflow.outcome("done");
};
const step = Workflow.stepsOf(TaskSchema.make({ fields: task.fields })).code({ ...Workflow.STEP_DEFAULTS, endStates: ["done"], run });

describe("decodeExportedValue", () => {
  /** A diagram that binds to one of these prints the reason, so its text is what a workflow's author sees. */
  test.each([
    { name: "text", value: "text", reason: "Expected object" },
    { name: "a list", value: [1], reason: "Expected object" },
    { name: "a function", value: () => 1, reason: "Expected object" },
    { name: "an unknown kind of step", value: { ...step, kind: "human" }, reason: 'Expected "code" | "agent"\n  at ["kind"]' },
    { name: "a step without end states", value: { ...step, endStates: [] }, reason: 'Missing key\n  at ["endStates"][0]' },
    {
      name: "a step whose group isn't text",
      value: { ...step, maybeModelGroup: Option.some(1) },
      reason: 'Expected string\n  at ["maybeModelGroup"]["value"]',
    },
    { name: "a step whose activity isn't an Option", value: { ...step, maybeActivity: "decision" }, reason: 'Expected Option\n  at ["maybeActivity"]' },
    {
      name: "a step of an unknown activity",
      value: { ...step, maybeActivity: Option.some({ kind: "agent" }) },
      reason: 'Expected "code" | "decision" | "human"\n  at ["maybeActivity"]["value"]["kind"]',
    },
    { name: "a step whose outcome labels aren't a map", value: { ...step, outcomeLabels: {} }, reason: 'Expected ReadonlyMap\n  at ["outcomeLabels"]' },
    {
      name: "a step whose resources aren't a list",
      value: { ...step, access: { resources: "source" } },
      reason: 'Expected array\n  at ["access"]["resources"]',
    },
    {
      name: "a step of version 4",
      value: { kind: "code", endStates: ["done"], access: { services: [] }, retries: { limit: 2, delayMs: 1, giveUp: "done" }, run },
      reason: "it isn't a step of @jive-sh/workflow-platform 5: make it with Workflow.stepsOf, and rebuild a package it comes from with version 5",
    },
    {
      name: "settings with a lock and records kept as version 4 took them",
      value: { ...settings, inProgress: { limit: 1, per: "count" }, retention: { days: 3 } },
      reason: "it is written for @jive-sh/workflow-platform 4: retention is maybeRetention now, inProgress is maybeInProgress now",
    },
    { name: "settings without a CPU budget", value: { ...settings, budgets: { agents: 1 } }, reason: 'Missing key\n  at ["budgets"]["cpu"]' },
    { name: "settings whose groups aren't an object", value: { ...settings, modelGroups: "writing" }, reason: 'Expected object\n  at ["modelGroups"]' },
    {
      name: "settings with a resource of no type",
      value: { ...settings, resources: { source: { provider: "git-host" } } },
      reason: 'Missing key\n  at ["resources"]["source"]["type"]',
    },
  ])("says why $name is no definition, and keeps the value", ({ value, reason }) => {
    expect(decodeExportedValue(value)).toEqual({ _tag: "NotADefinition", reason, value });
  });

  test("splits a built workflow's end states into those a parent's step ends in and those a change event resumes", () => {
    const graph = {
      name: "built",
      events: [{ kind: "task" }, { kind: "change" }, { kind: "change", resumes: "parked" }, { kind: "task", resumes: "done" }],
    };
    expect(decodeExportedValue({ name: "built", task, endStates: ["done", "parked"], graph })).toEqual({
      _tag: "BuiltWorkflow",
      endStates: ["done"],
      resumedEndStates: ["parked"],
      task: {
        fields: new Map([
          ["names", { list: true }],
          ["count", { list: false }],
        ]),
      },
    });
    expect(decodeExportedValue({ name: "built", task, endStates: ["done", "parked"], graph: { name: "built" } })).toMatchObject({
      endStates: ["done", "parked"],
      resumedEndStates: [],
    });
  });

  test("reads no fields from a task schema that isn't an object's", () => {
    expect(decodeExportedValue({ fields: Schema.String, files: [] })).toMatchObject({ _tag: "TaskSchema", task: { fields: new Map() } });
  });
});
