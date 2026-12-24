import { describe, expect, test } from "bun:test";
import { Effect, Option, Result, Schema } from "effect";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readWorkflowDiagram } from "../bpmn/read-workflow-diagram";
import { decodeExportedValue, type PackageDefinitions } from "../definitions/definitions";
import { formatDiagnostic } from "../diagnostic";
import * as fixtureDecompileGame from "../fixtures/decomp-workflows/src/decompile-game";
import * as fixtureFullByteCheck from "../fixtures/decomp-workflows/src/full-byte-check";
import * as fixtureIndex from "../fixtures/decomp-workflows/src/index";
import * as fixtureMatchAFunction from "../fixtures/decomp-workflows/src/match-a-function";
import { emitWorkflowDefinition } from "../emit-workflow-definition";
import { validateWorkflowDiagram } from "./validate-workflow-diagram";

const exportsOf = (namespace: object) =>
  new Map(Object.entries(namespace).map(([name, value]) => [name, decodeExportedValue(value)]));

const definitions: PackageDefinitions = {
  indexModulePath: "./src/index.ts",
  indexExports: exportsOf(fixtureIndex),
  workflowModules: new Map([
    ["./src/match-a-function.ts", { _tag: "Loaded", exports: exportsOf(fixtureMatchAFunction) }],
    ["./src/decompile-game.ts", { _tag: "Loaded", exports: exportsOf(fixtureDecompileGame) }],
    ["./src/full-byte-check.ts", { _tag: "Loaded", exports: exportsOf(fixtureFullByteCheck) }],
    [
      "./src/no-defaults.ts",
      {
        _tag: "Loaded",
        exports: exportsOf({
          fullByteCheckEveryDay: { task: { fields: Schema.Struct({ checkedBytes: Schema.Number }), files: [] }, endStates: ["checked"], budgets: { agents: 0, cpu: 1 } },
        }),
      },
    ],
  ]),
  diagramWorkflows: new Map([["matchAFunction", { endStates: fixtureMatchAFunction.matchAFunction.endStates, resumedEndStates: [] }]]),
};

const WORKFLOWS = join(import.meta.dir, "../fixtures/decomp-workflows/workflows");
/** The sample diagrams from bpmn-try, with jive:schema naming the exported task schema. */
const MATCH_A_FUNCTION = readFileSync(join(WORKFLOWS, "match-a-function.bpmn"), "utf8");
const DECOMPILE_GAME = readFileSync(join(WORKFLOWS, "decompile-game.bpmn"), "utf8");
const FULL_BYTE_CHECK = readFileSync(join(WORKFLOWS, "full-byte-check.bpmn"), "utf8");

/** The source with one literal replaced, failing the test when the literal isn't there exactly once. */
const edited = (input: { readonly source: string; readonly from: string; readonly to: string }): string => {
  expect(input.source.split(input.from).length).toBe(2);
  return input.source.replace(input.from, input.to);
};
const matchAFunctionWith = (from: string, to: string) => edited({ source: MATCH_A_FUNCTION, from, to });
const decompileGameWith = (from: string, to: string) => edited({ source: DECOMPILE_GAME, from, to });
const fullByteCheckWith = (from: string, to: string) => edited({ source: FULL_BYTE_CHECK, from, to });

const validate = async (source: string) => {
  const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source }));
  const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
  return [...read.diagnostics, ...(Result.isFailure(validated) ? validated.failure : [])];
};

/** Each problem as `<element id>: <message>`. */
const problemsOf = async (source: string) => (await validate(source)).map((diagnostic) => `${diagnostic.element}: ${diagnostic.message}`);

describe("validateWorkflowDiagram", () => {
  test("compiles the source, child activity and guard without replacing the routing end state", async () => {
    const source = matchAFunctionWith('jive:kind="task"', 'jive:kind="task" jive:resource="repository" jive:eventTypes="opened reopened"')
      .replace('name="matched"', 'name="matched" jive:guard="Matches the original"')
      .replace('jive:export="decompile">', 'jive:export="decompile"><bpmn:documentation>Wait for source.</bpmn:documentation>');
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source }));
    expect(read.diagnostics).toEqual([]);
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const graph = Result.getOrThrow(validated);
    const emitted = emitWorkflowDefinition({ graph, indexModulePath: "./src/index.ts" }).contents;
    expect(emitted).toContain('title: "Match a function"');
    expect(emitted).toContain('source: {"resource":"repository","eventTypes":["opened","reopened"]}');
    expect(emitted).toContain('activity: {"title":"Decompile","description":"Wait for source."}');
    expect(emitted).toContain('decompile: Workflow.withOutcomeLabels(step.workflow({ workflow: decompile, activity: {"title":"Decompile","description":"Wait for source."} }), {"matched":"Matches the original"})');
    expect(emitted).toContain('endState: "matched" }, to: { step: "fitTheSource" }');
    expect(emitted).not.toContain("guard:");
  });

  test("rejects an incomplete event source and a resource on a timer", async () => {
    for (const source of [
      matchAFunctionWith('jive:kind="task"', 'jive:kind="task" jive:resource="repository"'),
      fullByteCheckWith('jive:kind="timer"', 'jive:kind="timer" jive:resource="repository" jive:eventTypes="opened"'),
    ]) expect(await problemsOf(source)).toContainEqual(expect.stringContaining("jive:eventTypes"));
  });

  test("rejects a guard that could not label a step outcome", async () => {
    const source = matchAFunctionWith('sourceRef="functionArrives"', 'sourceRef="functionArrives" jive:guard="Unreachable"');
    expect(await problemsOf(source)).toContainEqual(expect.stringContaining("jive:guard"));
  });

  test("accepts the Match a function and Decompile game samples", async () => {
    expect(await problemsOf(MATCH_A_FUNCTION)).toEqual([]);
    expect(await problemsOf(DECOMPILE_GAME)).toEqual([]);
    expect(await problemsOf(FULL_BYTE_CHECK)).toEqual([]);
  });

  test("names the file, the line and the element of each problem", async () => {
    const line = MATCH_A_FUNCTION.split("\n").findIndex((text) => text.includes('<bpmn:callActivity id="build"')) + 1;
    expect((await validate(matchAFunctionWith('jive:export="build"', 'jive:export="biuld"'))).map(formatDiagnostic)).toEqual([
      `match-a-function.bpmn:${line} (build): ./src/index.ts exports nothing named biuld, and no diagram in this package defines a workflow by that name`,
    ]);
  });

  test("fails on an export that isn't a step or workflow", async () => {
    expect(await problemsOf(decompileGameWith('jive:export="link"', 'jive:export="notAStep"'))).toEqual([
      "link: decompileGame: export notAStep isn't a step or workflow definition: Expected object",
    ]);
  });

  test("fails on a step bound with a kind other than its export's", async () => {
    expect(await problemsOf(decompileGameWith('jive:export="link"', 'jive:export="learnFromBlocked"'))).toEqual([
      "link: this step is bound as code, but the export learnFromBlocked is an agent step",
    ]);
  });

  test("fails on a step drawn as another BPMN element than its kind's", async () => {
    expect(await problemsOf(matchAFunctionWith('jive:kind="workflow" jive:export="decompile"', 'jive:kind="code" jive:export="decompile"'))).toEqual([
      'decompile: a jive:kind="code" step is drawn as bpmn:ServiceTask; this one is bpmn:CallActivity',
    ]);
  });

  test("fails on a decision flow named by an end state the step doesn't declare", async () => {
    expect(await problemsOf(matchAFunctionWith('name="found something new"', 'name="found something newer"'))).toEqual([
      'foundSomethingNew: step learnFromBlocked has no end state "found something newer"; it declares "nothing new", "found something new"',
      'learnEnded: end state "found something new" of step learnFromBlocked has nowhere to go: no flow out of this decision is named "found something new"',
    ]);
  });

  test("fails on a step end state no flow out of its decision takes", async () => {
    const withoutNothingNew = [
      '      <bpmn:outgoing>nothingNew</bpmn:outgoing>\n',
      '      <bpmn:incoming>nothingNew</bpmn:incoming>\n',
      '    <bpmn:sequenceFlow id="nothingNew" name="nothing new" sourceRef="learnEnded" targetRef="endNoProgress" />\n',
    ].reduce((source, line) => edited({ source, from: line, to: "" }), MATCH_A_FUNCTION);
    expect(await problemsOf(withoutNothingNew)).toEqual([
      'learnEnded: end state "nothing new" of step learnFromBlocked has nowhere to go: no flow out of this decision is named "nothing new"',
    ]);
  });

  test("fails on a step with several end states and no decision after it", async () => {
    expect(await problemsOf(matchAFunctionWith(' jive:ends="decompile"', ""))).toEqual([
      "decompileEnded: this gateway has no jive:ends, so it only joins flows and has one flow out; a decision names the step whose end states it branches on in jive:ends",
      'decompile: end states "matched", "no progress" of step decompile have nowhere to go: a step with more than one end state leads into an exclusive gateway with jive:ends="decompile", with a flow named by each',
    ]);
  });

  test("fails on a step with no flow out", async () => {
    const withoutToBehaves = [
      '      <bpmn:outgoing>toBehaves</bpmn:outgoing>\n',
      '      <bpmn:incoming>toBehaves</bpmn:incoming>\n',
      '    <bpmn:sequenceFlow id="toBehaves" sourceRef="behave" targetRef="endBehaves" />\n',
    ].reduce((source, line) => edited({ source, from: line, to: "" }), MATCH_A_FUNCTION);
    expect(await problemsOf(withoutToBehaves)).toEqual([
      'behave: end states "behaves" of step behave have nowhere to go: no flow leaves the step',
    ]);
  });

  test("fails on an unknown event", async () => {
    expect(await problemsOf(matchAFunctionWith('jive:kind="task"', 'jive:kind="arrival"'))).toEqual([
      'functionArrives: jive:kind="arrival" isn\'t an event: a start event\'s jive:kind is "task", "change", "timer", "request" or "list"',
    ]);
  });

  test("fails on an event drawn as another BPMN start event than its kind's", async () => {
    expect(await problemsOf(decompileGameWith('name="built functions changed" jive:kind="change"', 'name="built functions changed" jive:kind="timer"'))).toEqual([
      'builtFunctionsChanged: a jive:kind="timer" start event is a timer start event; this one is a conditional start event',
    ]);
  });

  test("fails on a task event naming a task schema that isn't exported", async () => {
    expect(await problemsOf(matchAFunctionWith('jive:schema="functionTask"', 'jive:schema="funcTask"'))).toEqual([
      "functionArrives: ./src/index.ts exports no task schema named funcTask",
    ]);
  });

  test("fails on a task event naming another workflow's task schema", async () => {
    expect(await problemsOf(matchAFunctionWith('jive:schema="functionTask"', 'jive:schema="programTask"'))).toEqual([
      "functionArrives: programTask isn't the task schema of this workflow, whose settings name another",
    ]);
  });

  test("fails on a change event for an unknown field", async () => {
    expect(await problemsOf(decompileGameWith('jive:field="builtFunctions"', 'jive:field="bilt"'))).toEqual([
      'builtFunctionsChanged: the workflow\'s task has no field "bilt"; its fields are "functions", "builtFunctions", "matchedFunctions", "name"',
    ]);
  });

  test("a change event that resumes an end state carries it into the graph", async () => {
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "decompile-game.bpmn", source: decompileGameWith('jive:field="builtFunctions"', 'jive:field="builtFunctions" jive:resumes="banked"') }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const events = Result.isSuccess(validated) ? validated.success.events : [];
    expect(events.find((event) => event.id === "change.builtFunctions")).toMatchObject({ kind: "change", resumes: Option.some("banked") });
  });

  test("fails on a change event resuming an end state the workflow doesn't declare", async () => {
    expect(await problemsOf(decompileGameWith('jive:field="builtFunctions"', 'jive:field="builtFunctions" jive:resumes="bank"'))).toEqual([
      'builtFunctionsChanged: jive:resumes names the end state "bank", which the workflow doesn\'t declare; it declares "every function behaves", "runs in the browser", "proven", "banked"',
    ]);
  });

  test("fails on jive:resumes on a start event that isn't a change event", async () => {
    expect(await problemsOf(matchAFunctionWith('jive:schema="functionTask"', 'jive:schema="functionTask" jive:resumes="behaves"'))).toEqual([
      'functionArrives: jive:resumes moves a task\'s waiting flows back when a field changes, so only a jive:kind="change" start event has it; this one is jive:kind="task"',
    ]);
  });

  test("fails on a line out of a sub-workflow's end state that one of its change events resumes", async () => {
    const resumingDecompile = { ...fixtureIndex.decompile, graph: { name: "decompile", events: [{ kind: "change", resumes: "no progress" }] } };
    const withResume: PackageDefinitions = { ...definitions, indexExports: new Map([...definitions.indexExports, ["decompile", decodeExportedValue(resumingDecompile)]]) };
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source: MATCH_A_FUNCTION }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions: withResume });
    const problems = Result.isFailure(validated) ? validated.failure.map(formatDiagnostic) : [];
    const line = MATCH_A_FUNCTION.split("\n").findIndex((text) => text.includes("<bpmn:sequenceFlow id=\"noProgress\"")) + 1;
    expect(problems).toContain(
      `match-a-function.bpmn:${line} (noProgress): "no progress" isn't an end of step decompile: one of its workflow's change events resumes it, so the step waits there and no line leaves it`,
    );
  });

  test("a sub-workflow step returns the fields jive:returns names, into the emitted step", async () => {
    const source = matchAFunctionWith('jive:export="decompile"', 'jive:export="decompile" jive:returns="source"');
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const graph = Result.isSuccess(validated) ? validated.success : undefined;
    expect(graph?.steps.find((step) => step.exportName === "decompile")).toMatchObject({ kind: "workflow", returns: ["source"] });
    const emitted = graph === undefined ? "" : emitWorkflowDefinition({ graph, indexModulePath: "./src/index.ts" }).contents;
    expect(emitted).toContain('    decompile: step.workflow({ workflow: decompile, returns: ["source"] }),');
  });

  test("fails on jive:returns naming a field the task doesn't have, or on a step that isn't a workflow", async () => {
    expect(await problemsOf(matchAFunctionWith('jive:export="decompile"', 'jive:export="decompile" jive:returns="nope"'))).toEqual([
      'decompile: jive:returns names "nope", which the workflow\'s task doesn\'t have; its fields are "address", "source"',
    ]);
    expect(await problemsOf(matchAFunctionWith('jive:export="learnFromBlocked"', 'jive:export="learnFromBlocked" jive:returns="source"'))).toEqual([
      "learnFromBlocked: jive:returns copies a sub-workflow task's fields onto this task when it ends, so only a workflow step without jive:each has it",
    ]);
  });

  test("a list start event keys one task per item, and leaves a task whose item left the list in its end state", async () => {
    const listed = edited({
      source: fullByteCheckWith('jive:kind="timer">', 'jive:kind="list" jive:key="checkedBytes" jive:leftAs="checked">'),
      from: "<bpmn:timerEventDefinition>\n        <bpmn:timeCycle xsi:type=\"bpmn:tFormalExpression\">R/P1D</bpmn:timeCycle>\n      </bpmn:timerEventDefinition>",
      to: "<bpmn:messageEventDefinition />",
    });
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: listed }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const graph = Result.getOrThrow(validated);
    expect(graph.events).toMatchObject([{ kind: "list", id: "list", key: "checkedBytes", leftAs: "checked" }]);
    expect(emitWorkflowDefinition({ graph, indexModulePath: "./src/index.ts" }).contents).toContain(
      '"list": { kind: "list", title: "every day", key: "checkedBytes", leftAs: "checked" }',
    );
    expect(await problemsOf(listed.replace('jive:leftAs="checked"', 'jive:leftAs="gone"'))).toEqual([
      'everyDay: jive:leftAs names the end state "gone", which the workflow doesn\'t declare; it declares "checked"',
    ]);
  });

  test("a guard after a parallel call labels the single ended outcome", async () => {
    const source = decompileGameWith('sourceRef="matchAFunction"', 'sourceRef="matchAFunction" jive:guard="All checks finished"');
    const { diagram } = await Effect.runPromise(readWorkflowDiagram({ file: "decompile-game.bpmn", source }));
    const graph = Result.getOrThrow(validateWorkflowDiagram({ diagram, definitions }));
    const emitted = emitWorkflowDefinition({ graph, indexModulePath: "./src/index.ts" }).contents;
    expect(emitted).toContain('matchAFunction: Workflow.withOutcomeLabels(step.each({ workflow: matchAFunction, each: "functions" }), {"ended":"All checks finished"})');
    expect(emitted).toContain('{ from: { step: "matchAFunction", endState: "ended" }, to: { end: "every function behaves" } }');
    expect(emitted).not.toContain("guard:");
  });

  test("jive:collect appends each sub-workflow task ending in jive:collectWhen to a list field", async () => {
    const collecting = decompileGameWith('jive:each="functions"', 'jive:each="functions" jive:collect="matchedFunctions" jive:collectWhen="behaves"');
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "decompile-game.bpmn", source: collecting }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const graph = Result.isSuccess(validated) ? validated.success : undefined;
    expect(graph?.steps.find((step) => step.exportName === "matchAFunction")).toMatchObject({
      kind: "workflow",
      collect: Option.some({ endState: "behaves", into: "matchedFunctions" }),
    });
    const emitted = graph === undefined ? "" : emitWorkflowDefinition({ graph, indexModulePath: "./src/index.ts" }).contents;
    expect(emitted).toContain(
      '    matchAFunction: step.each({ workflow: matchAFunction, each: "functions", collect: { endState: "behaves", into: "matchedFunctions" } }),',
    );
  });

  test("fails on jive:collect without jive:collectWhen, without jive:each, into a field that isn't a list, or on an end state the sub-workflow lacks", async () => {
    expect(await problemsOf(decompileGameWith('jive:each="functions"', 'jive:each="functions" jive:collect="matchedFunctions"'))).toEqual([
      "matchAFunction: jive:collect names the list field and jive:collectWhen the sub-workflow's end state whose tasks it collects, so a step has both or neither",
    ]);
    expect(await problemsOf(decompileGameWith('jive:each="functions"', 'jive:each="functions" jive:collect="name" jive:collectWhen="behaves"'))).toEqual([
      "matchAFunction: the task field \"name\" isn't a list, so jive:collect can't append to it",
    ]);
    expect(await problemsOf(decompileGameWith('jive:each="functions"', 'jive:each="functions" jive:collect="matchedFunctions" jive:collectWhen="matched"'))).toEqual([
      'matchAFunction: jive:collectWhen names "matched", which isn\'t an end state of matchAFunction; its end states are "behaves", "no progress"',
    ]);
    expect(
      await problemsOf(matchAFunctionWith('jive:export="decompile"', 'jive:export="decompile" jive:collect="source" jive:collectWhen="behaves"')),
    ).toEqual(["decompile: jive:collect appends each sub-workflow task's fields to a list as it ends, so only a step with jive:each has it"]);
  });

  test("fails on an inputs gate settled by an end state the workflow doesn't end in, and passes one it does", async () => {
    const gate = (inputsSettledBy: ReadonlyArray<string>): PackageDefinitions => ({
      ...definitions,
      indexExports: new Map([
        ...definitions.indexExports,
        ["fullByteCheck", decodeExportedValue({ kind: "code", endStates: ["checked"], inputsSettledBy, run: function* () {} })],
      ]),
    });
    const problemsWith = async (inputsSettledBy: ReadonlyArray<string>) => {
      const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: FULL_BYTE_CHECK }));
      const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions: gate(inputsSettledBy) });
      return (Result.isFailure(validated) ? validated.failure : []).filter((d) => d.element === "fullByteCheck").map((d) => d.message);
    };
    expect(await problemsWith(["measured"])).toEqual(['fullByteCheck is settled by "measured", which the workflow doesn\'t end in; it declares "checked"']);
    expect(await problemsWith(["checked"])).toEqual([]);
  });

  test("fails on jive:each over an unknown field", async () => {
    expect(await problemsOf(decompileGameWith('jive:each="functions"', 'jive:each="funtions"'))).toEqual([
      'matchAFunction: the workflow\'s task has no field "funtions"; its fields are "functions", "builtFunctions", "matchedFunctions", "name"',
    ]);
  });

  test("fails on jive:each over a field that isn't a list", async () => {
    expect(await problemsOf(decompileGameWith('jive:each="functions"', 'jive:each="name"'))).toEqual([
      "matchAFunction: the task field \"name\" isn't a list, so jive:each can't make one task per entry",
    ]);
  });

  test("fails on jive:each on a call activity that isn't parallel multi-instance", async () => {
    expect(await problemsOf(decompileGameWith('      <bpmn:multiInstanceLoopCharacteristics isSequential="false" />\n', ""))).toEqual([
      "matchAFunction: jive:each makes one task per list entry, so the call activity is drawn as parallel multi-instance",
    ]);
  });

  test("fails on a timer-started workflow whose task has a field without a default", async () => {
    expect(await problemsOf(fullByteCheckWith('jive:module="./src/full-byte-check.ts"', 'jive:module="./src/no-defaults.ts"'))).toEqual([
      "everyDay: a timer creates its task from the task schema's defaults, so every field needs one, or jive:turn names an export holding the turn task's fields; decoding {} fails: Missing key\n  at [\"checkedBytes\"]",
    ]);
  });

  /** The no-defaults workflow, whose timer names its turn's fields with `jive:turn`, and the index exports it may name. */
  const withTurn = async (turn: string) => {
    const source = fullByteCheckWith('jive:module="./src/full-byte-check.ts"', 'jive:module="./src/no-defaults.ts"').replace('jive:kind="timer"', `jive:kind="timer" jive:turn="${turn}"`);
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source }));
    const indexExports = new Map([
      ...definitions.indexExports,
      ["dailyTurn", decodeExportedValue({ checkedBytes: 0 })],
      ["misspeltTurn", decodeExportedValue({ checkedBites: 0 })],
    ]);
    return validateWorkflowDiagram({ diagram: read.diagram, definitions: { ...definitions, indexExports } });
  };

  test("a timer names its turn task's fields with jive:turn, so the task schema keeps its required fields, and the generated workflow passes them", async () => {
    const validated = await withTurn("dailyTurn");
    expect(Result.isSuccess(validated) ? validated.success.events : validated.failure).toMatchObject([{ kind: "timer", turn: Option.some("dailyTurn") }]);
    const emitted = Result.isSuccess(validated) ? emitWorkflowDefinition({ graph: validated.success, indexModulePath: "./src/index.ts" }).contents : "";
    expect(emitted).toContain('    "timer.1.day": { kind: "timer", title: "every day", everyMs: 86400000, fields: dailyTurn },');
    expect(emitted).toContain('import { fullByteCheck, dailyTurn } from "../index";');
  });

  test.each([
    { name: "an export that doesn't exist", turn: "noSuchTurn", problem: "everyDay: ./src/index.ts exports nothing named noSuchTurn, which jive:turn names as the timer's turn fields" },
    { name: "an export that is a step", turn: "fullByteCheck", problem: "everyDay: jive:turn names fullByteCheck, which isn't an object of the turn task's fields" },
    { name: "fields the task schema doesn't have", turn: "misspeltTurn", problem: "everyDay: the task schema can't make the timer's turn task from misspeltTurn" },
  ])("fails on jive:turn naming $name", async ({ turn, problem }) => {
    const validated = await withTurn(turn);
    expect(Result.isFailure(validated) ? validated.failure.map((diagnostic) => `${diagnostic.element}: ${diagnostic.message}`).join("\n") : "").toContain(problem);
  });

  test("fails on jive:turn on a start event that isn't a timer", async () => {
    expect(await problemsOf(matchAFunctionWith('jive:schema="functionTask"', 'jive:schema="functionTask" jive:turn="dailyTurn"'))).toEqual([
      'functionArrives: jive:turn names the fields of the task a timer\'s turn starts, so only a jive:kind="timer" start event has it; this one is jive:kind="task"',
    ]);
  });

  test("the process's bpmn:documentation is the workflow's description, its XML indentation dropped, and the generated workflow carries it", async () => {
    const documented = FULL_BYTE_CHECK.replace(
      '<bpmn:startEvent id="everyDay"',
      "<bpmn:documentation>\n      Checks every byte of the program\n      once a day.\n    </bpmn:documentation>\n    <bpmn:startEvent id=\"everyDay\"",
    );
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: documented }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    expect(Result.isSuccess(validated) ? validated.success.description : validated.failure).toEqual(Option.some("Checks every byte of the program\nonce a day."));
    const emitted = Result.isSuccess(validated) ? emitWorkflowDefinition({ graph: validated.success, indexModulePath: "./src/index.ts" }).contents : "";
    expect(emitted).toContain('  description: "Checks every byte of the program\\nonce a day.",');
  });

  test("a process with no bpmn:documentation has no description, and the generated workflow names none", async () => {
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: FULL_BYTE_CHECK }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    expect(Result.isSuccess(validated) ? validated.success.description : validated.failure).toEqual(Option.none());
    expect(Result.isSuccess(validated) ? emitWorkflowDefinition({ graph: validated.success, indexModulePath: "./src/index.ts" }).contents : "description").not.toContain("description");
  });

  test("a timer start event repeats every so many seconds, as decomp-service's Conversion check does every thirty", async () => {
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: fullByteCheckWith(">R/P1D<", ">R/PT30S<") }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    expect(Result.isSuccess(validated) ? validated.success.events : validated.failure).toMatchObject([{ kind: "timer", id: "timer.30.second", everyMs: 30_000 }]);
  });

  test("an unnamed timer keeps the platform title and a blank one fails", async () => {
    const source = fullByteCheckWith(' name="every day"', "");
    const { diagram } = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source }));
    const graph = Result.getOrThrow(validateWorkflowDiagram({ diagram, definitions }));
    expect(emitWorkflowDefinition({ graph, indexModulePath: "./src/index.ts" }).contents).toContain(
      '"timer.1.day": { kind: "timer", everyMs: 86400000 }',
    );
    expect(await problemsOf(fullByteCheckWith('name="every day"', 'name="  "'))).toContainEqual(expect.stringContaining("cannot be blank"));
  });

  test("fails on a timer start event without a repeating timeCycle", async () => {
    expect(await problemsOf(fullByteCheckWith(">R/P1D<", ">P1D<"))).toEqual([
      'everyDay: a timer start event repeats on a timeCycle such as R/P1D, R/PT6H, R/PT30M, R/PT30S or R/P1W; this one has "P1D"',
    ]);
  });

  test("fails on an end event naming an end state the workflow doesn't declare", async () => {
    expect(await problemsOf(matchAFunctionWith('jive:end="behaves"', 'jive:end="behaved"'))).toEqual([
      'endBehaves: the workflow has no end state "behaved"; it declares "behaves", "no progress"',
    ]);
  });

  test("fails on a jive attribute the extension doesn't define", async () => {
    expect(await problemsOf(matchAFunctionWith('jive:end="behaves"', 'jive:end="behaves" jive:color="green"'))).toEqual([
      "endBehaves: unknown attribute <jive:color>",
    ]);
  });

  test("fails on a BPMN element a workflow can't run yet, naming it", async () => {
    expect(await problemsOf(matchAFunctionWith("  </bpmn:process>", '    <bpmn:parallelGateway id="fork" />\n  </bpmn:process>'))).toEqual([
      "fork: bpmn:ParallelGateway isn't supported in a workflow yet: a workflow is start events, tasks, call activities, exclusive gateways and end events",
    ]);
  });

  test("fails on a process that doesn't name its workflow's settings", async () => {
    expect(await problemsOf(matchAFunctionWith(' jive:export="matchAFunction" jive:module="./src/match-a-function.ts"', ""))).toEqual([
      "matchAFunction: the process names its workflow's settings with jive:export and the module exporting them with jive:module",
    ]);
  });

  test("fails on a file that isn't BPMN XML", async () => {
    expect(await problemsOf("<bpmn:definitions")).toEqual([
      "bpmn:definitions: the file isn't BPMN 2.0 XML: unparsable content <bpmn:definitions detected",
    ]);
  });
});

describe("a line limit", () => {
  /** Match a function with `attributes` added to the sequence flow `flowId`. */
  const withFlowAttributes = (source: string, flowId: string, attributes: string) => {
    const opening = `<bpmn:sequenceFlow id="${flowId}" `;
    const start = source.indexOf(opening);
    const end = source.indexOf(" />", start);
    expect(start).toBeGreaterThan(-1);
    return `${source.slice(0, end)} ${attributes}${source.slice(end)}`;
  };
  const limited = (flowId: string, attributes: string) => withFlowAttributes(MATCH_A_FUNCTION, flowId, attributes);

  test("caps Learn from blocked's loop back to Decompile, into the graph and the emitted line", async () => {
    const source = limited("foundSomethingNew", 'jive:limit="3" jive:giveUp="nothing new"');
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const graph = Result.isSuccess(validated) ? validated.success : undefined;
    const lineOf = (endState: string) =>
      graph?.lines.find((line) => line.from._tag === "StepEnd" && line.from.step === "learnFromBlocked" && line.from.endState === endState);
    expect(lineOf("found something new")?.limit).toEqual(Option.some({ times: 3, giveUp: "nothing new" }));
    expect(lineOf("nothing new")?.limit).toEqual(Option.none());
    const emitted = graph === undefined ? "" : emitWorkflowDefinition({ graph, indexModulePath: "./src/index.ts" }).contents;
    expect(emitted).toContain(
      '    { from: { step: "learnFromBlocked", endState: "found something new" }, to: { step: "decompile" }, limit: { times: 3, giveUp: "nothing new" } },',
    );
    expect(emitted).toContain('    { from: { step: "learnFromBlocked", endState: "nothing new" }, to: { end: "no progress" } },');
  });

  test("names the file, the line and the flow of each problem", async () => {
    const source = limited("foundSomethingNew", 'jive:limit="3"');
    const line = source.split("\n").findIndex((text) => text.includes('<bpmn:sequenceFlow id="foundSomethingNew"')) + 1;
    expect((await validate(source)).map(formatDiagnostic)).toEqual([
      `match-a-function.bpmn:${line} (foundSomethingNew): jive:limit caps how many times a flow travels this line and jive:giveUp names the end state it leaves through after that, so a flow has both or neither`,
    ]);
  });

  test.each([
    { name: "jive:limit without jive:giveUp", attributes: 'jive:limit="3"' },
    { name: "jive:giveUp without jive:limit", attributes: 'jive:giveUp="nothing new"' },
  ])("fails on $name", async ({ attributes }) => {
    expect(await problemsOf(limited("foundSomethingNew", attributes))).toEqual([
      "foundSomethingNew: jive:limit caps how many times a flow travels this line and jive:giveUp names the end state it leaves through after that, so a flow has both or neither",
    ]);
  });

  test.each([
    { name: "out of a start event", flowId: "toBackInLine" },
    { name: "out of a gateway that only joins flows", flowId: "toDecompile" },
    { name: "from a step into its decision", flowId: "toDecompileEnded" },
  ])("fails on a limit on a flow $name, which isn't a step's end-state flow", async ({ flowId }) => {
    expect(await problemsOf(limited(flowId, 'jive:limit="2" jive:giveUp="matched"'))).toEqual([
      `${flowId}: jive:limit caps a line out of a step's end state, so only a flow out of a step's decision (jive:ends) or out of a step with one end state has it`,
    ]);
  });

  test.each([
    { name: "zero", times: "0" },
    { name: "a fraction", times: "1.5" },
    { name: "negative", times: "-1" },
    { name: "a word", times: "two" },
    { name: "empty", times: "" },
  ])("fails on a limit that is $name", async ({ times }) => {
    expect(await problemsOf(limited("foundSomethingNew", `jive:limit="${times}" jive:giveUp="nothing new"`))).toEqual([
      `foundSomethingNew: jive:limit="${times}" isn't a number of travels: it is a whole number, at least 1`,
    ]);
  });

  test("fails on giving up through an end state the step doesn't declare", async () => {
    expect(await problemsOf(limited("foundSomethingNew", 'jive:limit="3" jive:giveUp="gave up"'))).toEqual([
      'foundSomethingNew: jive:giveUp names "gave up", which isn\'t an end state of step learnFromBlocked; it declares "nothing new", "found something new"',
    ]);
  });

  test("fails on giving up through the flow's own end state, as the one flow of a step with one end state always would", async () => {
    expect(await problemsOf(limited("foundSomethingNew", 'jive:limit="3" jive:giveUp="found something new"'))).toEqual([
      'foundSomethingNew: jive:giveUp names "found something new", the end state this flow leaves on; a flow past its limit leaves through another of step learnFromBlocked\'s end states',
    ]);
    expect(await problemsOf(limited("toBuild", 'jive:limit="1" jive:giveUp="fitted"'))).toEqual([
      'toBuild: jive:giveUp names "fitted", the end state this flow leaves on; a flow past its limit leaves through another of step fitTheSource\'s end states',
    ]);
  });

  test("fails on giving up through an end state whose own flow is limited too", async () => {
    const both = withFlowAttributes(limited("foundSomethingNew", 'jive:limit="3" jive:giveUp="nothing new"'), "nothingNew", 'jive:limit="1" jive:giveUp="found something new"');
    expect(await problemsOf(both)).toEqual([
      'nothingNew: jive:giveUp names "found something new", whose own flow foundSomethingNew has a jive:limit too; a flow past its limit gives up through an end state whose flow has none',
      'foundSomethingNew: jive:giveUp names "nothing new", whose own flow nothingNew has a jive:limit too; a flow past its limit gives up through an end state whose flow has none',
    ]);
  });

  test("fails on giving up through a sub-workflow end state that one of its change events resumes", async () => {
    const resumingDecompile = { ...fixtureIndex.decompile, graph: { name: "decompile", events: [{ kind: "change", resumes: "no progress" }] } };
    const withResume: PackageDefinitions = { ...definitions, indexExports: new Map([...definitions.indexExports, ["decompile", decodeExportedValue(resumingDecompile)]]) };
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source: limited("matched", 'jive:limit="2" jive:giveUp="no progress"') }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions: withResume });
    const problems = Result.isFailure(validated) ? validated.failure.map((diagnostic) => `${diagnostic.element}: ${diagnostic.message}`) : [];
    expect(problems).toContain(
      'matched: jive:giveUp names "no progress", which isn\'t an end of step decompile: one of its workflow\'s change events resumes it, so no line leaves it',
    );
  });
});

describe("a workflow's resources", () => {
  const source = { provider: "git-host", type: "repository" };
  /** A code-only workflow can declare resources without any model groups. */
  const problemsWith = async (input: { readonly declares?: unknown; readonly uses?: ReadonlyArray<string> }) => {
    const settings = { ...fixtureFullByteCheck.fullByteCheckEveryDay, ...(input.declares !== undefined ? { resources: input.declares } : {}) };
    const fullByteCheck = { ...fixtureIndex.fullByteCheck, ...(input.uses !== undefined ? { access: { services: [], resources: input.uses } } : {}) };
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: FULL_BYTE_CHECK }));
    const validated = validateWorkflowDiagram({
      diagram: read.diagram,
      definitions: {
        ...definitions,
        indexExports: exportsOf({ ...fixtureIndex, fullByteCheck }),
        workflowModules: new Map([["./src/full-byte-check.ts", { _tag: "Loaded", exports: exportsOf({ fullByteCheckEveryDay: settings }) }]]),
      },
    });
    return Result.isFailure(validated) ? validated.failure.map((diagnostic) => diagnostic.message) : [];
  };

  test("can be used by a step that names one the settings declare", async () => {
    expect(await problemsWith({ declares: { source }, uses: ["source"] })).toEqual([]);
  });

  test.each([
    { name: "undeclared, in a workflow that declares none", declares: undefined, says: "it declares none" },
    { name: "undeclared, beside one that is declared", declares: { board: { provider: "task-board", type: "board" } }, says: 'it declares "board"' },
  ])("refuse a step using one $name", async ({ declares, says }) => {
    expect((await problemsWith({ declares, uses: ["source"] }))[0]).toBe(
      `fullByteCheckEveryDay › fullByteCheck uses the resource "source", which the workflow doesn't declare; ${says}`,
    );
  });

  test.each([
    { name: "no provider", resource: { type: "repository" } },
    { name: "no type", resource: { provider: "git-host" } },
    { name: "an empty type", resource: { provider: "git-host", type: "" } },
  ])("refuse a declaration with $name", async ({ resource }) => {
    expect(await problemsWith({ declares: { source: resource } })).not.toEqual([]);
  });
});
