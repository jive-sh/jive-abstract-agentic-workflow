import { describe, expect, test } from "bun:test";
import { Effect, Option, Result, Schema } from "effect";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readWorkflowDiagram } from "../bpmn/read-workflow-diagram";
import { decodeExportedValue, type PackageDefinitions } from "../definitions/definitions";
import { formatDiagnostic } from "../diagnostic";
import * as fixtureDecompileGame from "../fixtures/decomp-workflows/src/decompile-game";
import * as fixtureFullByteCheck from "../fixtures/decomp-workflows/src/full-byte-check";
import * as fixtureIndex from "../fixtures/decomp-workflows/src/index";
import * as fixtureMatchAFunction from "../fixtures/decomp-workflows/src/match-a-function";
import { emitWorkflowDefinition } from "../emit-workflow-definition";
import type { WorkflowEvent, WorkflowGraph } from "./graph";
import { TASK_EVENT_ID, taskEventIdOf } from "./task-event-id";
import { validateWorkflowDiagram } from "./validate-workflow-diagram";

const exportsOf = (namespace: object) => new Map(Object.entries(namespace).map(([name, value]) => [name, decodeExportedValue(value)]));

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
          fullByteCheckEveryDay: {
            task: { fields: Schema.Struct({ checkedBytes: Schema.Number }), files: [] },
            endStates: ["checked"],
            budgets: { agents: 0, cpu: 1 },
          },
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

const validate = async (source: string, against: PackageDefinitions = definitions) => {
  const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source }));
  const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions: against });
  return [...read.diagnostics, ...(Result.isFailure(validated) ? validated.failure : [])];
};

/** The definition the graph compiles to. */
const definitionOf = (graph: WorkflowGraph) => emitWorkflowDefinition({ graph, indexModulePath: "./src/index.ts", maybeSourcePackage: Option.none() }).contents;

/** Each problem as `<element id>: <message>`. */
const problemsOf = async (source: string, against: PackageDefinitions = definitions) =>
  (await validate(source, against)).map((diagnostic) => `${diagnostic.element}: ${diagnostic.message}`);

describe("validateWorkflowDiagram", () => {
  test("compiles the source, child activity and guard without replacing the routing end state", async () => {
    const source = matchAFunctionWith('jive:kind="task"', 'jive:kind="task" jive:resource="repository" jive:eventTypes="opened reopened"')
      .replace('name="matched"', 'name="matched" jive:guard="Matches the original"')
      .replace('jive:export="decompile">', 'jive:export="decompile"><bpmn:documentation>Wait for source.</bpmn:documentation>');
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source }));
    expect(read.diagnostics).toEqual([]);
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const graph = Result.getOrThrow(validated);
    const emitted = definitionOf(graph);
    expect(emitted).toContain('maybeTitle: Option.some("Match a function")');
    expect(emitted).toContain('maybeSource: Option.some({"resource":"repository","eventTypes":["opened","reopened"]})');
    expect(emitted).toContain(
      'decompile: Workflow.withOutcomeLabels(step.workflow({ ...Workflow.STEP_DEFAULTS, workflow: decompile, maybeActivity: Option.some({ ...Workflow.ACTIVITY_DEFAULTS, title: "Decompile", description: "Wait for source." }) }), {"matched":"Matches the original"})',
    );
    expect(emitted).toContain('endState: "matched" }, to: { step: "fitTheSource" }');
    expect(emitted).not.toContain("guard:");
  });

  test("rejects an incomplete event source and a resource on a timer", async () => {
    for (const source of [
      matchAFunctionWith('jive:kind="task"', 'jive:kind="task" jive:resource="repository"'),
      fullByteCheckWith('jive:kind="timer"', 'jive:kind="timer" jive:resource="repository" jive:eventTypes="opened"'),
    ])
      expect(await problemsOf(source)).toContainEqual(expect.stringContaining("jive:eventTypes"));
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
      "      <bpmn:outgoing>nothingNew</bpmn:outgoing>\n",
      "      <bpmn:incoming>nothingNew</bpmn:incoming>\n",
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
      "      <bpmn:outgoing>toBehaves</bpmn:outgoing>\n",
      "      <bpmn:incoming>toBehaves</bpmn:incoming>\n",
      '    <bpmn:sequenceFlow id="toBehaves" sourceRef="behave" targetRef="endBehaves" />\n',
    ].reduce((source, line) => edited({ source, from: line, to: "" }), MATCH_A_FUNCTION);
    expect(await problemsOf(withoutToBehaves)).toEqual(['behave: end states "behaves" of step behave have nowhere to go: no flow leaves the step']);
  });

  test("fails on an unknown event", async () => {
    expect(await problemsOf(matchAFunctionWith('jive:kind="task"', 'jive:kind="arrival"'))).toEqual([
      'functionArrives: jive:kind="arrival" isn\'t an event: a start event\'s jive:kind is "task", "change", "timer", "request" or "list"',
    ]);
  });

  test("fails on an event drawn as another BPMN start event than its kind's", async () => {
    expect(
      await problemsOf(decompileGameWith('name="built functions changed" jive:kind="change"', 'name="built functions changed" jive:kind="timer"')),
    ).toEqual(['builtFunctionsChanged: a jive:kind="timer" start event is a timer start event; this one is a conditional start event']);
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

  test("a change event that resumes an end state carries it into the graph and the generated workflow", async () => {
    const read = await Effect.runPromise(
      readWorkflowDiagram({
        file: "decompile-game.bpmn",
        source: decompileGameWith('jive:field="builtFunctions"', 'jive:field="builtFunctions" jive:resumes="banked"'),
      }),
    );
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const graph = Result.getOrThrow(validated);
    expect(graph.events).toContainEqual(expect.objectContaining({ id: "change.builtFunctions", kind: "change", resumes: Option.some("banked") }));
    expect(definitionOf(graph)).toContain('field: "builtFunctions", maybeResumes: Option.some("banked") }');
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
    const withResume: PackageDefinitions = {
      ...definitions,
      indexExports: new Map([...definitions.indexExports, ["decompile", decodeExportedValue(resumingDecompile)]]),
    };
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source: MATCH_A_FUNCTION }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions: withResume });
    const problems = Result.isFailure(validated) ? validated.failure.map(formatDiagnostic) : [];
    const line = MATCH_A_FUNCTION.split("\n").findIndex((text) => text.includes('<bpmn:sequenceFlow id="noProgress"')) + 1;
    expect(problems).toContain(
      `match-a-function.bpmn:${line} (noProgress): "no progress" isn't an end of step decompile: one of its workflow's change events resumes it, so the step waits there and no line leaves it`,
    );
  });

  test("a sub-workflow step returns the fields jive:returns names, into the emitted step", async () => {
    const source = matchAFunctionWith('jive:export="decompile"', 'jive:export="decompile" jive:returns="source"');
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const graph = Result.getOrThrow(validated);
    expect(graph.steps).toContainEqual(expect.objectContaining({ exportName: "decompile", kind: "workflow", returns: ["source"] }));
    const emitted = definitionOf(graph);
    expect(emitted).toContain('    decompile: step.workflow({ ...Workflow.STEP_DEFAULTS, workflow: decompile, returns: ["source"] }),');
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
      from: '<bpmn:timerEventDefinition>\n        <bpmn:timeCycle xsi:type="bpmn:tFormalExpression">R/P1D</bpmn:timeCycle>\n      </bpmn:timerEventDefinition>',
      to: "<bpmn:messageEventDefinition />",
    });
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: listed }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const graph = Result.getOrThrow(validated);
    expect(graph.events).toMatchObject([{ kind: "list", id: "list", key: "checkedBytes", leftAs: "checked" }]);
    expect(definitionOf(graph)).toContain(
      '"list": { ...Workflow.EVENT_DEFAULTS, kind: "list", maybeTitle: Option.some("every day"), key: "checkedBytes", leftAs: "checked" }',
    );
    expect(await problemsOf(listed.replace('jive:leftAs="checked"', 'jive:leftAs="gone"'))).toEqual([
      'everyDay: jive:leftAs names the end state "gone", which the workflow doesn\'t declare; it declares "checked"',
    ]);
  });

  test("a guard after a parallel call labels the single ended outcome", async () => {
    const source = decompileGameWith('sourceRef="matchAFunction"', 'sourceRef="matchAFunction" jive:guard="All checks finished"');
    const { diagram } = await Effect.runPromise(readWorkflowDiagram({ file: "decompile-game.bpmn", source }));
    const graph = Result.getOrThrow(validateWorkflowDiagram({ diagram, definitions }));
    const emitted = definitionOf(graph);
    expect(emitted).toContain(
      'matchAFunction: Workflow.withOutcomeLabels(step.each({ ...Workflow.STEP_DEFAULTS, workflow: matchAFunction, each: "functions" }), {"ended":"All checks finished"})',
    );
    expect(emitted).toContain('{ ...Workflow.LINE_DEFAULTS, from: { step: "matchAFunction", endState: "ended" }, to: { end: "every function behaves" } }');
    expect(emitted).not.toContain("guard:");
  });

  test("jive:collect appends each sub-workflow task ending in jive:collectWhen to a list field", async () => {
    const collecting = decompileGameWith('jive:each="functions"', 'jive:each="functions" jive:collect="matchedFunctions" jive:collectWhen="behaves"');
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "decompile-game.bpmn", source: collecting }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const graph = Result.getOrThrow(validated);
    expect(graph.steps).toContainEqual(
      expect.objectContaining({
        exportName: "matchAFunction",
        kind: "workflow",
        collect: Option.some({ endState: "behaves", into: "matchedFunctions" }),
      }),
    );
    const emitted = definitionOf(graph);
    expect(emitted).toContain(
      '    matchAFunction: step.each({ ...Workflow.STEP_DEFAULTS, workflow: matchAFunction, each: "functions", maybeCollect: Option.some({ endState: "behaves", into: "matchedFunctions" } as const) }),',
    );
  });

  test("fails on jive:collect without jive:collectWhen, without jive:each, into a field that isn't a list, or on an end state the sub-workflow lacks", async () => {
    expect(await problemsOf(decompileGameWith('jive:each="functions"', 'jive:each="functions" jive:collect="matchedFunctions"'))).toEqual([
      "matchAFunction: jive:collect names the list field and jive:collectWhen the sub-workflow's end state whose tasks it collects, so a step has both or neither",
    ]);
    expect(await problemsOf(decompileGameWith('jive:each="functions"', 'jive:each="functions" jive:collect="name" jive:collectWhen="behaves"'))).toEqual([
      "matchAFunction: the task field \"name\" isn't a list, so jive:collect can't append to it",
    ]);
    expect(
      await problemsOf(decompileGameWith('jive:each="functions"', 'jive:each="functions" jive:collect="matchedFunctions" jive:collectWhen="matched"')),
    ).toEqual(['matchAFunction: jive:collectWhen names "matched", which isn\'t an end state of matchAFunction; its end states are "behaves", "no progress"']);
    expect(await problemsOf(matchAFunctionWith('jive:export="decompile"', 'jive:export="decompile" jive:collect="source" jive:collectWhen="behaves"'))).toEqual(
      ["decompile: jive:collect appends each sub-workflow task's fields to a list as it ends, so only a step with jive:each has it"],
    );
  });

  test("fails on an inputs gate settled by an end state the workflow doesn't end in, and passes one it does", async () => {
    const gate = (inputsSettledBy: ReadonlyArray<string>): PackageDefinitions => ({
      ...definitions,
      indexExports: new Map([
        ...definitions.indexExports,
        ["fullByteCheck", decodeExportedValue({ ...fixtureIndex.fullByteCheck, maybeInputsSettledBy: Option.some(inputsSettledBy) })],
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
    const source = fullByteCheckWith('jive:module="./src/full-byte-check.ts"', 'jive:module="./src/no-defaults.ts"').replace(
      'jive:kind="timer"',
      `jive:kind="timer" jive:turn="${turn}"`,
    );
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
    const emitted = Result.isSuccess(validated) ? definitionOf(validated.success) : "";
    expect(emitted).toContain(
      '    "timer.1.day": { ...Workflow.EVENT_DEFAULTS, kind: "timer", maybeTitle: Option.some("every day"), everyMs: 86400000, turnFields: Workflow.turnWith(dailyTurn) },',
    );
    expect(emitted).toContain('import { fullByteCheck, dailyTurn } from "../index";');
  });

  test.each([
    {
      name: "an export that doesn't exist",
      turn: "noSuchTurn",
      problem: "everyDay: ./src/index.ts exports nothing named noSuchTurn, which jive:turn names as the timer's turn fields",
    },
    {
      name: "an export that is a step",
      turn: "fullByteCheck",
      problem: "everyDay: jive:turn names fullByteCheck, which isn't an object of the turn task's fields",
    },
    {
      name: "fields the task schema doesn't have",
      turn: "misspeltTurn",
      problem: "everyDay: the task schema can't make the timer's turn task from misspeltTurn",
    },
  ])("fails on jive:turn naming $name", async ({ turn, problem }) => {
    const validated = await withTurn(turn);
    expect(Result.isFailure(validated) ? validated.failure.map((diagnostic) => `${diagnostic.element}: ${diagnostic.message}`).join("\n") : "").toContain(
      problem,
    );
  });

  test("fails on jive:turn on a start event that isn't a timer", async () => {
    expect(await problemsOf(matchAFunctionWith('jive:schema="functionTask"', 'jive:schema="functionTask" jive:turn="dailyTurn"'))).toEqual([
      'functionArrives: jive:turn names the fields of the task a timer\'s turn starts, so only a jive:kind="timer" start event has it; this one is jive:kind="task"',
    ]);
  });

  test("the process's bpmn:documentation is the workflow's description, its XML indentation dropped, and the generated workflow carries it", async () => {
    const documented = FULL_BYTE_CHECK.replace(
      '<bpmn:startEvent id="everyDay"',
      '<bpmn:documentation>\n      Checks every byte of the program\n      once a day.\n    </bpmn:documentation>\n    <bpmn:startEvent id="everyDay"',
    );
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: documented }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    expect(Result.isSuccess(validated) ? validated.success.description : validated.failure).toEqual(
      Option.some("Checks every byte of the program\nonce a day."),
    );
    const emitted = Result.isSuccess(validated) ? definitionOf(validated.success) : "";
    expect(emitted).toContain('  maybeDescription: Option.some("Checks every byte of the program\\nonce a day."),');
  });

  test("a process with no bpmn:documentation has no description, and the generated workflow names none", async () => {
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: FULL_BYTE_CHECK }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    expect(Result.isSuccess(validated) ? validated.success.description : validated.failure).toEqual(Option.none());
    expect(Result.isSuccess(validated) ? definitionOf(validated.success) : "Description").not.toContain("Description");
  });

  test("a generated workflow imports Option only where it uses it, since a package's type check refuses an unused import", async () => {
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: FULL_BYTE_CHECK }));
    const graph = Result.getOrThrow(validateWorkflowDiagram({ diagram: read.diagram, definitions }));
    const importsOption = 'import { Option } from "effect";';
    expect(definitionOf({ ...graph, title: Option.some("Check every byte") })).toContain(importsOption);
    const untitled = { ...graph, title: Option.none(), events: graph.events.map((event) => ({ ...event, title: Option.none() })) };
    expect(definitionOf(untitled)).not.toContain("Option");
  });

  test("a timer start event repeats every so many seconds, as decomp-service's Conversion check does every thirty", async () => {
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: fullByteCheckWith(">R/P1D<", ">R/PT30S<") }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    expect(Result.isSuccess(validated) ? validated.success.events : validated.failure).toMatchObject([
      { kind: "timer", id: "timer.30.second", everyMs: 30_000 },
    ]);
  });

  test("an unnamed timer keeps the platform title and a blank one fails", async () => {
    const source = fullByteCheckWith(' name="every day"', "");
    const { diagram } = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source }));
    const graph = Result.getOrThrow(validateWorkflowDiagram({ diagram, definitions }));
    expect(definitionOf(graph)).toContain('"timer.1.day": { ...Workflow.EVENT_DEFAULTS, kind: "timer", everyMs: 86400000 }');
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
    expect(await problemsOf("<bpmn:definitions")).toEqual(["bpmn:definitions: the file isn't BPMN 2.0 XML: unparsable content <bpmn:definitions detected"]);
  });
});

describe("what a diagram leaves out, or says twice", () => {
  const SERVICE = '<bpmn:serviceTask id="link" name="Link" jive:kind="code" jive:export="link">';
  const MATCH_LOOP = '<bpmn:multiInstanceLoopCharacteristics isSequential="false" />';

  test.each([
    {
      name: "a step without jive:kind and jive:export",
      source: matchAFunctionWith(' jive:kind="agent" jive:export="learnFromBlocked"', ""),
      problem: 'learnFromBlocked: this step has no jive:kind and jive:export, so nothing runs it: jive:kind is "code", "agent" or "workflow"',
    },
    {
      name: "an unknown kind of step",
      source: matchAFunctionWith('jive:kind="agent"', 'jive:kind="robot"'),
      problem: 'learnFromBlocked: jive:kind="robot" isn\'t a kind of step: it is "code", "agent" or "workflow"',
    },
    {
      name: "a step twice",
      source: matchAFunctionWith('jive:export="build"', 'jive:export="fitTheSource"'),
      problem: `build: the step fitTheSource is already element fitTheSource at line ${MATCH_A_FUNCTION.split("\n").findIndex((text) => text.includes('id="fitTheSource"')) + 1}; a step appears once in a workflow`,
    },
    {
      name: "a task schema as a step",
      source: decompileGameWith('jive:export="link"', 'jive:export="programTask"'),
      problem: "link: export programTask is a task schema, not a step or workflow",
    },
    {
      name: "a workflow's settings as a step",
      source: decompileGameWith('jive:export="link"', 'jive:export="decompileGame"'),
      problem: "link: export decompileGame is a workflow's settings, but no diagram in this package compiles them into a workflow",
    },
    {
      name: "a sequential multi-instance step",
      source: decompileGameWith('isSequential="false"', 'isSequential="true"'),
      problem: "matchAFunction: a sequential multi-instance step isn't supported yet: one task per list entry is a parallel multi-instance call activity",
    },
    {
      name: "a parallel multi-instance step without jive:each",
      source: decompileGameWith(' jive:each="functions"', ""),
      problem: "matchAFunction: a parallel multi-instance call activity names the list field it runs over in jive:each",
    },
    {
      name: "jive:each on a code step",
      source: decompileGameWith(SERVICE, `${SERVICE.replace(">", ' jive:each="functions">')}${MATCH_LOOP}`),
      problem: "link: only a workflow step can run each entry of a list; link is a code step",
    },
    {
      name: "a returned field the sub-workflow's task doesn't have",
      source: decompileGameWith('jive:export="findFunctions"', 'jive:export="findFunctions" jive:returns="name"'),
      problem: 'findFunctions: jive:returns names "name", which findFunctions\'s task doesn\'t have; its fields are "address", "source"',
    },
    {
      name: "a collected field the workflow's task doesn't have",
      source: decompileGameWith('jive:each="functions"', 'jive:each="functions" jive:collect="gone" jive:collectWhen="behaves"'),
      problem:
        'matchAFunction: jive:collect names "gone", which the workflow\'s task doesn\'t have; its fields are "functions", "builtFunctions", "matchedFunctions", "name"',
    },
    {
      name: "a start event without jive:kind",
      source: matchAFunctionWith('jive:kind="task" ', ""),
      problem: 'functionArrives: this start event has no jive:kind, so no event starts it: jive:kind is "task", "change", "timer" or "request"',
    },
    {
      name: "a task event without a schema",
      source: matchAFunctionWith(' jive:schema="functionTask"', ""),
      problem: "functionArrives: a task start event names the workflow's task schema in jive:schema",
    },
    {
      name: "a change event without a field",
      source: decompileGameWith(' jive:field="builtFunctions"', ""),
      problem: "builtFunctionsChanged: a change start event names the task field it watches in jive:field",
    },
    {
      name: "a list event without a key",
      source: matchAFunctionWith('jive:kind="task"', 'jive:kind="list" jive:leftAs="behaves"'),
      problem:
        "functionArrives: a list start event names the field that keys its items in jive:key, and the end state of a task whose item left the list in jive:leftAs",
    },
    {
      name: "a list event keyed by an unknown field",
      source: matchAFunctionWith('jive:kind="task"', 'jive:kind="list" jive:key="gone" jive:leftAs="behaves"'),
      problem: 'functionArrives: the workflow\'s task has no field "gone"; its fields are "address", "source"',
    },
    {
      name: "a timer without a timeCycle",
      source: fullByteCheckWith('<bpmn:timeCycle xsi:type="bpmn:tFormalExpression">R/P1D</bpmn:timeCycle>', ""),
      problem: "everyDay: a timer start event repeats on a timeCycle such as R/P1D, R/PT6H, R/PT30M, R/PT30S or R/P1W; this one has none",
    },
    {
      name: "two start events on one event",
      source: decompileGameWith('jive:field="matchedFunctions"', 'jive:field="builtFunctions"'),
      problem: "matchedFunctionsChanged: the start event builtFunctionsChanged already starts a flow on the same event",
    },
    {
      name: "a start event with two flows out",
      source: matchAFunctionWith(
        "  </bpmn:process>",
        '    <bpmn:sequenceFlow id="more" sourceRef="functionArrives" targetRef="decompile" />\n  </bpmn:process>',
      ),
      problem: "functionArrives: a start event has one flow out; this one has 2",
    },
    {
      name: "a step with two flows out",
      source: matchAFunctionWith("  </bpmn:process>", '    <bpmn:sequenceFlow id="more" sourceRef="build" targetRef="endBehaves" />\n  </bpmn:process>'),
      problem: 'build: a step has one flow out; to branch on its end states, lead it into an exclusive gateway with jive:ends="build"',
    },
    {
      name: "a flow into a start event",
      source: matchAFunctionWith("  </bpmn:process>", '    <bpmn:sequenceFlow id="more" sourceRef="build" targetRef="functionArrives" />\n  </bpmn:process>'),
      problem: "more: a flow can't lead into the start event functionArrives",
    },
    {
      name: "a flow out of an end event",
      source: matchAFunctionWith("  </bpmn:process>", '    <bpmn:sequenceFlow id="more" sourceRef="endBehaves" targetRef="build" />\n  </bpmn:process>'),
      problem: "more: a flow can't leave the end event endBehaves",
    },
    {
      name: "an unnamed flow out of a decision",
      source: matchAFunctionWith('id="nothingNew" name="nothing new"', 'id="nothingNew"'),
      problem: 'nothingNew: a flow out of the decision on learnFromBlocked is named by one of its end states: "nothing new", "found something new"',
    },
    {
      name: "two flows named by one end state",
      source: matchAFunctionWith('name="found something new"', 'name="nothing new"'),
      problem: 'foundSomethingNew: end state "nothing new" of step learnFromBlocked already leaves through flow nothingNew',
    },
    {
      name: "gateways that only lead back to themselves",
      source: matchAFunctionWith(
        'id="toDecompile" sourceRef="backInLine" targetRef="decompile"',
        'id="toDecompile" sourceRef="backInLine" targetRef="backInLine"',
      ),
      problem: "backInLine: these gateways only join flows and lead back to themselves without a step in between",
    },
    {
      name: "a decision on a step that isn't there",
      source: matchAFunctionWith('jive:ends="decompile"', 'jive:ends="gone"'),
      problem: 'decompileEnded: jive:ends="gone" names no step of this workflow',
    },
    {
      name: "a decision that isn't right after its step",
      source: matchAFunctionWith('jive:ends="decompile"', 'jive:ends="build"'),
      problem: "decompileEnded: the decision on build comes right after it: its one flow in comes from that step",
    },
    {
      name: "an end event without jive:end",
      source: matchAFunctionWith(' jive:end="behaves"', ""),
      problem: "endBehaves: this end event has no jive:end naming which of the workflow's end states a task reaches",
    },
    {
      name: "a step nothing leads to",
      source: decompileGameWith(
        'id="toLink" sourceRef="builtFunctionsChanged" targetRef="link"',
        'id="toLink" sourceRef="builtFunctionsChanged" targetRef="supplyWindowsCalls"',
      ),
      problem: "link: step link is never reached: no event or end state leads to it",
    },
    {
      name: "a module that can't be loaded",
      source: matchAFunctionWith('jive:module="./src/match-a-function.ts"', 'jive:module="./src/gone.ts"'),
      problem: 'matchAFunction: the module "./src/gone.ts" can\'t be loaded',
    },
    {
      name: "settings the module doesn't export",
      source: matchAFunctionWith('jive:export="matchAFunction"', 'jive:export="gone"'),
      problem: 'matchAFunction: "./src/match-a-function.ts" exports nothing named gone',
    },
    {
      name: "a task schema as the workflow's settings",
      source: matchAFunctionWith('jive:export="matchAFunction"', 'jive:export="functionTask"'),
      problem: "matchAFunction: the export functionTask of \"./src/match-a-function.ts\" isn't a workflow's settings: expected { task, endStates, budgets }",
    },
  ])("fails on $name", async ({ source, problem }) => {
    expect(await problemsOf(source)).toContain(problem);
  });

  test("reports a problem once, and not what only follows from it", async () => {
    // The flow out of a step that isn't there, and the guard on it.
    expect(
      await problemsOf(matchAFunctionWith('jive:export="build"', 'jive:export="biuld"').replace('id="toBehave"', 'id="toBehave" jive:guard="Built"')),
    ).toEqual(["build: ./src/index.ts exports nothing named biuld, and no diagram in this package defines a workflow by that name"]);
    // The flow to an end event without an end state, and the guard on it, though the code labels that outcome too.
    const learnFromBlocked = { ...fixtureIndex.learnFromBlocked, outcomeLabels: new Map([["nothing new", "Stuck"]]) };
    const source = matchAFunctionWith(' jive:end="no progress"', "").replace('id="nothingNew"', 'id="nothingNew" jive:guard="Blocked"');
    expect(await problemsOf(source, { ...definitions, indexExports: exportsOf({ ...fixtureIndex, learnFromBlocked }) })).toEqual([
      "endNoProgress: this end event has no jive:end naming which of the workflow's end states a task reaches",
    ]);
  });

  test("reports a model group's problem at each step it affects, or at the process when no step uses the group", async () => {
    const unassigned = { ...fixtureIndex, learnFromBlocked: { ...fixtureIndex.learnFromBlocked, maybeModelGroup: Option.none() } };
    expect(await problemsOf(MATCH_A_FUNCTION, { ...definitions, indexExports: exportsOf(unassigned) })).toEqual([
      "learnFromBlocked: matchAFunction › learnFromBlocked: agent step learnFromBlocked requires a declared agent model group",
    ]);
    const settings = fixtureMatchAFunction.matchAFunction;
    const withGroup = (spare: object): PackageDefinitions => ({
      ...definitions,
      workflowModules: new Map([
        [
          "./src/match-a-function.ts",
          { _tag: "Loaded", exports: exportsOf({ matchAFunction: { ...settings, modelGroups: { ...settings.modelGroups, spare } } }) },
        ],
      ]),
    });
    expect(await problemsOf(MATCH_A_FUNCTION, withGroup({ kind: "agent", choices: [] }))).toEqual([
      "matchAFunction: matchAFunction: model group spare must contain at least one choice",
    ]);
    expect(await problemsOf(MATCH_A_FUNCTION, withGroup({ kind: "agent" }))).toEqual([
      'matchAFunction: matchAFunction: model group spare: Missing key\n  at ["choices"]',
    ]);
  });

  /** Such a flow used to be left out, so a step whose only flow led to an annotation compiled with its end state going nowhere. */
  test("fails on a flow that starts at or leads to something no task can reach, such as an annotation", async () => {
    const annotated = (from: string, to: string) =>
      matchAFunctionWith(from, to).replace("  </bpmn:process>", '    <bpmn:textAnnotation id="note" />\n  </bpmn:process>');
    expect(
      await problemsOf(annotated('id="toBehaves" sourceRef="behave" targetRef="endBehaves"', 'id="toBehaves" sourceRef="behave" targetRef="note"')),
    ).toEqual(["toBehaves: this flow leads to \"note\", which isn't an event, step or gateway of the workflow's process, so no task can travel it"]);
    expect(
      await problemsOf(annotated("  </bpmn:process>", '    <bpmn:sequenceFlow id="more" sourceRef="note" targetRef="build" />\n  </bpmn:process>')),
    ).toEqual(["more: this flow starts at \"note\", which isn't an event, step or gateway of the workflow's process, so no task can travel it"]);
  });

  test("fails on a process without a start event", async () => {
    const withoutStart = FULL_BYTE_CHECK.replace(/<bpmn:startEvent[^]*<\/bpmn:startEvent>/, "")
      .replace(/<bpmn:sequenceFlow id="toFullByteCheck".*\n/, "")
      .replace("<bpmn:incoming>toFullByteCheck</bpmn:incoming>", "");
    expect(await problemsOf(withoutStart)).toEqual(["fullByteCheckEveryDay: the workflow has no start event, so nothing ever runs it"]);
  });

  test("fails on a sub-workflow whose every end state one of its change events resumes, since its step would never end", async () => {
    const parked = { ...fixtureIndex.build, graph: { name: "build", events: [{ kind: "change", resumes: "built" }] } };
    const { diagram } = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source: MATCH_A_FUNCTION }));
    const validated = validateWorkflowDiagram({ diagram, definitions: { ...definitions, indexExports: exportsOf({ ...fixtureIndex, build: parked }) } });
    expect(Result.isFailure(validated) ? validated.failure.map(({ element, message }) => `${element}: ${message}`) : []).toContain(
      "build: matchAFunction: step build has no outcomes",
    );
  });

  test.each([
    { cycle: "R/P2W", id: "timer.2.week", everyMs: 1_209_600_000 },
    { cycle: "R/P1D", id: "timer.1.day", everyMs: 86_400_000 },
    { cycle: "R/PT6H", id: "timer.6.hour", everyMs: 21_600_000 },
    { cycle: "R/PT30M", id: "timer.30.minute", everyMs: 1_800_000 },
    { cycle: "R/PT05S", id: "timer.5.second", everyMs: 5_000 },
  ])("a timer on $cycle repeats every $everyMs ms", async ({ cycle, id, everyMs }) => {
    const { diagram } = await Effect.runPromise(readWorkflowDiagram({ file: "full-byte-check.bpmn", source: fullByteCheckWith(">R/P1D<", `>${cycle}<`) }));
    expect(Result.getOrThrow(validateWorkflowDiagram({ diagram, definitions })).events).toMatchObject([{ kind: "timer", id, everyMs }]);
  });

  test.each(["R/PT1D", "R/P1H", "R/P1M", "R/PT1W", "R/P1DT6H", "R/P", "R/PD", "R/P-1D", "R/P1.5D", "R5/P1D", "R/P1D ", "r/p1d"])(
    "no timer repeats on %p",
    async (cycle) => {
      expect(await problemsOf(fullByteCheckWith(">R/P1D<", `>${cycle}<`))).toEqual([
        `everyDay: a timer start event repeats on a timeCycle such as R/P1D, R/PT6H, R/PT30M, R/PT30S or R/P1W; this one has "${cycle}"`,
      ]);
    },
  );
});

describe("a line limit", () => {
  /** Match a function with `attributes` added to the sequence flow `flowId`. */
  const withFlowAttributes = (source: string, flowId: string, attributes: string) => {
    const opening = `<bpmn:sequenceFlow id="${flowId}" `;
    return edited({ source, from: opening, to: `${opening}${attributes} ` });
  };
  const limited = (flowId: string, attributes: string) => withFlowAttributes(MATCH_A_FUNCTION, flowId, attributes);

  test("caps Learn from blocked's loop back to Decompile, into the graph and the emitted line", async () => {
    const source = limited("foundSomethingNew", 'jive:limit="3" jive:giveUp="nothing new"');
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source }));
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions });
    const graph = Result.getOrThrow(validated);
    const lineOf = (endState: string) => ({ _tag: "StepEnd", step: "learnFromBlocked", endState });
    expect(graph.lines).toContainEqual(
      expect.objectContaining({ from: lineOf("found something new"), limit: Option.some({ times: 3, giveUp: "nothing new" }) }),
    );
    expect(graph.lines).toContainEqual(expect.objectContaining({ from: lineOf("nothing new"), limit: Option.none() }));
    const emitted = definitionOf(graph);
    expect(emitted).toContain(
      '    { ...Workflow.LINE_DEFAULTS, from: { step: "learnFromBlocked", endState: "found something new" }, to: { step: "decompile" }, maybeLimit: Option.some({ times: 3, giveUp: "nothing new" } as const) },',
    );
    expect(emitted).toContain('    { ...Workflow.LINE_DEFAULTS, from: { step: "learnFromBlocked", endState: "nothing new" }, to: { end: "no progress" } },');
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
    const both = withFlowAttributes(
      limited("foundSomethingNew", 'jive:limit="3" jive:giveUp="nothing new"'),
      "nothingNew",
      'jive:limit="1" jive:giveUp="found something new"',
    );
    expect(await problemsOf(both)).toEqual([
      'nothingNew: jive:giveUp names "found something new", whose own flow foundSomethingNew has a jive:limit too; a flow past its limit gives up through an end state whose flow has none',
      'foundSomethingNew: jive:giveUp names "nothing new", whose own flow nothingNew has a jive:limit too; a flow past its limit gives up through an end state whose flow has none',
    ]);
  });

  test("fails on giving up through a sub-workflow end state that one of its change events resumes", async () => {
    const resumingDecompile = { ...fixtureIndex.decompile, graph: { name: "decompile", events: [{ kind: "change", resumes: "no progress" }] } };
    const withResume: PackageDefinitions = {
      ...definitions,
      indexExports: new Map([...definitions.indexExports, ["decompile", decodeExportedValue(resumingDecompile)]]),
    };
    const read = await Effect.runPromise(
      readWorkflowDiagram({ file: "match-a-function.bpmn", source: limited("matched", 'jive:limit="2" jive:giveUp="no progress"') }),
    );
    const validated = validateWorkflowDiagram({ diagram: read.diagram, definitions: withResume });
    const problems = Result.isFailure(validated) ? validated.failure.map((diagnostic) => `${diagnostic.element}: ${diagnostic.message}`) : [];
    expect(problems).toContain(
      "matched: jive:giveUp names \"no progress\", which isn't an end of step decompile: one of its workflow's change events resumes it, so no line leaves it",
    );
  });
});

describe("a workflow's resources", () => {
  const source = { provider: "git-host", type: "repository" };
  const usesSource = { access: { services: [], resources: ["source"] } };
  /** A code-only workflow can declare resources without any model groups. `inSettings` and `inStep` are added to its settings and its step. */
  const problemsWith = async (input: { readonly inSettings: object; readonly inStep: object }) => {
    const settings = { ...fixtureFullByteCheck.fullByteCheckEveryDay, ...input.inSettings };
    const fullByteCheck = { ...fixtureIndex.fullByteCheck, ...input.inStep };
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
    expect(await problemsWith({ inSettings: { resources: { source } }, inStep: usesSource })).toEqual([]);
  });

  test.each([
    { name: "undeclared, in a workflow that declares none", inSettings: {}, says: "it declares none" },
    {
      name: "undeclared, beside one that is declared",
      inSettings: { resources: { board: { provider: "task-board", type: "board" } } },
      says: 'it declares "board"',
    },
  ])("refuse a step using one $name", async ({ inSettings, says }) => {
    expect(await problemsWith({ inSettings, inStep: usesSource })).toContain(
      `fullByteCheckEveryDay › fullByteCheck uses the resource "source", which the workflow doesn't declare; ${says}`,
    );
  });

  test.each([
    { name: "no provider", resource: { type: "repository" } },
    { name: "no type", resource: { provider: "git-host" } },
    { name: "an empty type", resource: { provider: "git-host", type: "" } },
  ])("refuse a declaration with $name", async ({ resource }) => {
    expect(await problemsWith({ inSettings: { resources: { source: resource } }, inStep: {} })).not.toEqual([]);
  });
});

describe("several task start events", () => {
  /** The graph a diagram compiles to, failing the test on any problem. */
  const graphOf = async (source: string) => {
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "match-a-function.bpmn", source }));
    expect(read.diagnostics).toEqual([]);
    return Result.getOrThrow(validateWorkflowDiagram({ diagram: read.diagram, definitions }));
  };
  const lineOf = (source: string, text: string) => source.split("\n").findIndex((each) => each.includes(text)) + 1;
  const sourceOf = (event: WorkflowEvent) =>
    event.kind === "task" || event.kind === "request"
      ? Option.match(event.source, { onNone: () => "none", onSome: ({ resource, eventTypes }) => `${resource}: ${eventTypes.join(" ")}` })
      : "none";

  /** Match a function with a second task start event, on a repository's pushes, and its first on a document's comments. */
  const TWO_TASK_EVENTS = edited({
    source: matchAFunctionWith(
      "  </bpmn:process>",
      [
        '    <bpmn:startEvent id="functionPushed" name="a function is pushed" jive:kind="task" jive:schema="functionTask" jive:resource="repository" jive:eventTypes="push">',
        '      <bpmn:messageEventDefinition messageRef="functionTask" />',
        "    </bpmn:startEvent>",
        '    <bpmn:sequenceFlow id="fromPush" sourceRef="functionPushed" targetRef="backInLine" />',
        "  </bpmn:process>",
      ].join("\n"),
    ),
    from: 'jive:schema="functionTask">',
    to: 'jive:schema="functionTask" jive:resource="document" jive:eventTypes="document.comment">',
  });

  /** Decompile game with a second task start event whose element id is `id`. */
  const programPushedAs = (id: string) =>
    decompileGameWith(
      "  </bpmn:process>",
      [
        `    <bpmn:startEvent id="${id}" name="a program is pushed" jive:kind="task" jive:schema="programTask" jive:resource="repository" jive:eventTypes="push">`,
        '      <bpmn:messageEventDefinition messageRef="programTask" />',
        "    </bpmn:startEvent>",
        `    <bpmn:sequenceFlow id="fromPush" sourceRef="${id}" targetRef="findFunctions" />`,
        "  </bpmn:process>",
      ].join("\n"),
    );

  test("keep the event id task when a diagram has one", async () => {
    expect((await graphOf(MATCH_A_FUNCTION)).events.map((event) => event.id)).toEqual(["task"]);
    expect((await graphOf(DECOMPILE_GAME)).events.map((event) => event.id)).toEqual(["task", "change.builtFunctions", "change.matchedFunctions", "request"]);
  });

  test("each compile to their element's id, with their own line, resource and event types", async () => {
    const graph = await graphOf(TWO_TASK_EVENTS);
    expect(graph.events.map((event) => ({ id: event.id, kind: event.kind, line: event.line, source: sourceOf(event) }))).toEqual([
      { id: "functionArrives", kind: "task", line: lineOf(TWO_TASK_EVENTS, 'id="functionArrives"'), source: "document: document.comment" },
      { id: "functionPushed", kind: "task", line: lineOf(TWO_TASK_EVENTS, 'id="functionPushed"'), source: "repository: push" },
    ]);
    const fromEvents = graph.lines.filter((line) => line.from._tag === "Event");
    expect(fromEvents.map(({ from, to }) => ({ from, to }))).toEqual([
      { from: { _tag: "Event", event: "functionArrives" }, to: { _tag: "Step", step: "decompile" } },
      { from: { _tag: "Event", event: "functionPushed" }, to: { _tag: "Step", step: "decompile" } },
    ]);
    const emitted = definitionOf(graph);
    expect(emitted).toContain(
      '    "functionArrives": { ...Workflow.EVENT_DEFAULTS, kind: "task", maybeTitle: Option.some("a function arrives"), maybeSource: Option.some({"resource":"document","eventTypes":["document.comment"]}) },',
    );
    expect(emitted).toContain(
      '    "functionPushed": { ...Workflow.EVENT_DEFAULTS, kind: "task", maybeTitle: Option.some("a function is pushed"), maybeSource: Option.some({"resource":"repository","eventTypes":["push"]}) },',
    );
    expect(emitted).toContain('{ ...Workflow.LINE_DEFAULTS, from: { event: "functionPushed" }, to: { step: "decompile" } }');
    expect(emitted).not.toContain('"task":');
  });

  const LONG_ID = "f".repeat(195);
  test.each([
    {
      name: "an id another event compiles to",
      source: programPushedAs("request"),
      problem: `request: the start event onRequest at line ${lineOf(DECOMPILE_GAME, 'id="onRequest"')} compiles to the event "request" too; with more than one task start event, each task event takes its element's id, so give this one another`,
    },
    {
      name: "an id longer than a comment on it can name",
      source: programPushedAs(LONG_ID),
      problem: `${LONG_ID}: with more than one task start event, each task event takes its element's id, and this one can't: a comment on the event names it by its id, which is at most 194 characters`,
    },
    {
      name: "the id __proto__",
      source: programPushedAs("__proto__"),
      problem:
        "__proto__: with more than one task start event, each task event takes its element's id, and this one can't: the platform keeps events in objects keyed by id, where __proto__ is no key",
    },
  ])("fail on $name, naming the element", async ({ source, problem }) => {
    expect(await problemsOf(source)).toEqual([problem]);
  });

  test("fail on two with one element id, naming it", async () => {
    expect(await problemsOf(programPushedAs("programArrives"))).toContainEqual(
      expect.stringContaining("programArrives: another element already has the id programArrives; each element's id is its own"),
    );
  });

  /**
   * Every diagram of jive-sh's workflow packages, copied from each package's main on 2027-01-01: comment-answering at
   * ebffcfb, compute-check at bb43f72, command-doc-maintenance at d16562a, dependency-updates at 85a9127 and
   * skill-refinement at b8eb4cf.
   */
  const JIVE_SH_DIAGRAMS = join(import.meta.dir, "../fixtures/jive-sh-diagrams");
  const jiveShDiagrams = readdirSync(JIVE_SH_DIAGRAMS).flatMap((packageName) =>
    readdirSync(join(JIVE_SH_DIAGRAMS, packageName)).map((file) => ({
      name: `${packageName}/${file}`,
      packageName,
      source: readFileSync(join(JIVE_SH_DIAGRAMS, packageName, file), "utf8"),
    })),
  );

  test("cover the diagrams of all five of jive-sh's workflow packages", () => {
    expect(new Set(jiveShDiagrams.map(({ packageName }) => packageName)).size).toBe(5);
  });

  test.each(jiveShDiagrams)("leave $name's task event at the id task, so its graph is what it compiled to before", async ({ source }) => {
    const read = await Effect.runPromise(readWorkflowDiagram({ file: "diagram.bpmn", source }));
    expect(read.diagnostics).toEqual([]);
    const taskStartEvents = read.diagram.nodes.filter((node) => node._tag === "StartEvent" && Option.contains(node.kind, "task"));
    expect(taskStartEvents.length).toBeLessThanOrEqual(1);
    for (const node of taskStartEvents) expect(taskEventIdOf({ element: node.id, taskStartEvents: taskStartEvents.length })).toBe(TASK_EVENT_ID);
  });
});
