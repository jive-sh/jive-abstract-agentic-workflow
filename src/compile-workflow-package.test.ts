import { BunServices } from "@effect/platform-bun";
import { activityOfGraph, Workflow } from "@jive-sh/workflow-platform";
import { describe, expect, test } from "bun:test";
import { Array as Arr, Effect, Layer, Option, Result, Schema, Struct } from "effect";
import { currentEnvironment } from "jive-abstract-library";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { compileWorkflowPackage } from "./compile-workflow-package";
import { formatDiagnostic } from "./diagnostic";
import type { GeneratedFile } from "./emit-workflow-definition";
import { answer, answerAComment, checkReply, commentTask } from "./fixtures/limited-loop/src";
import { workflowNames as limitedLoopWorkflowNames } from "./fixtures/limited-loop/src/generated/workflow-names";
import { workflows as limitedLoopWorkflows } from "./fixtures/limited-loop/src/generated/workflows";
import { ModuleLoaderLive } from "./module-loader/impl";
import { ModuleLoader } from "./module-loader/interface";
import { sampleTask } from "./template/src";

const FIXTURE_PACKAGE = join(import.meta.dir, "fixtures/decomp-workflows");
const LIMITED_LOOP_PACKAGE = join(import.meta.dir, "fixtures/limited-loop");
const TEMPLATE_PACKAGE = join(import.meta.dir, "template");

const compile = (input: { readonly packageRoot: string; readonly maybeGitRemoteUrl: Option.Option<string> }) =>
  Effect.runPromise(Effect.provide(compileWorkflowPackage(input), [BunServices.layer, ModuleLoaderLive]));

const compileFixture = () => compile({ packageRoot: FIXTURE_PACKAGE, maybeGitRemoteUrl: Option.none() });

const contentsOf = (files: ReadonlyArray<GeneratedFile>, path: string): string =>
  Option.getOrThrow(Arr.findFirst(files, (file) => file.path === path)).contents;
const generated = async (path: string) => contentsOf(await compileFixture(), path);

/** A generated file as the audit's formatter writes it, which is how the limited-loop fixture keeps its own. */
const formatted = async ({ path, contents }: GeneratedFile): Promise<string> => {
  const library = join(import.meta.dir, "../node_modules/jive-abstract-library");
  const args = [`--config=${join(library, "bunfig.toml")}`, "fmt", "--no-script", "--no-config", "--no-editorconfig", `--stdin-filepath=${path}`];
  const format = Bun.spawn([join(library, "bin/jive-library"), ...args], {
    env: { ...currentEnvironment(), BUN_BE_BUN: "1" },
    stdin: new Blob([contents]),
    stdout: "pipe",
    stderr: "inherit",
  });
  const text = await new Response(format.stdout).text();
  expect(await format.exited).toBe(0);
  return text;
};

/** What the type checker says about each statement, written by a package that builds its steps for the limited-loop workflow. */
const typeErrorsOf = async (statements: ReadonlyArray<string>): Promise<ReadonlyArray<string>> => {
  const folder = join(import.meta.dir, "../.scratch", Bun.randomUUIDv7());
  try {
    const file = join(folder, "steps.ts");
    const preamble = [
      'import { Workflow } from "@jive-sh/workflow-platform";',
      'import { answer, answerAComment, checkReply, commentTask } from "../../src/fixtures/limited-loop/src";',
      "const step = Workflow.stepsOf(commentTask, answerAComment.modelGroups);",
      'const draft = { endStates: ["drafted"], run: answer.run } as const;',
    ];
    await Bun.write(file, [...preamble, ...statements].join("\n"));
    const { options } = ts.convertCompilerOptionsFromJson(
      { strict: true, skipLibCheck: true, noEmit: true, lib: ["ESNext"], target: "ESNext", module: "ESNext", moduleResolution: "bundler", types: ["bun"] },
      folder,
    );
    const program = ts.createProgram([file], options);
    const steps = Option.getOrThrow(Option.fromUndefinedOr(program.getSourceFile(file)));
    return program.getSemanticDiagnostics(steps).map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

describe("compileWorkflowPackage", () => {
  test("compiles the template jive create renders", async () => {
    const files = await compile({ packageRoot: TEMPLATE_PACKAGE, maybeGitRemoteUrl: Option.none() });
    expect(files.map((file) => file.path)).toEqual(["src/generated/sampleWorkflow.ts", "src/generated/workflows.ts", "src/generated/workflow-names.ts"]);
    expect(contentsOf(files, "src/generated/sampleWorkflow.ts")).toContain('"task": { kind: "task", title: "Greeting requested" }');
    expect(contentsOf(files, "src/generated/sampleWorkflow.ts")).not.toContain("withOutcomeLabels");
  });

  test("the template's task is stored with its greeting as text, or without one", () => {
    const stored = [{ name: "Ada" }, { name: "Ada", greeting: "Hello, Ada" }];
    const tasks = stored.map((fields) => Schema.decodeUnknownSync(sampleTask.fields)(fields));
    expect(tasks).toEqual([
      { name: "Ada", greeting: Option.none() },
      { name: "Ada", greeting: Option.some("Hello, Ada") },
    ]);
    expect(tasks.map((fields) => Schema.encodeSync(sampleTask.fields)(fields))).toEqual(stored);
  });

  test("compiles each diagram into a workflow definition, and lists them and their names for an organization", async () => {
    expect((await compileFixture()).map((file) => file.path)).toEqual([
      "src/generated/decompileGame.ts",
      "src/generated/fullByteCheckEveryDay.ts",
      "src/generated/matchAFunction.ts",
      "src/generated/workflows.ts",
      "src/generated/workflow-names.ts",
    ]);
  });

  test("lists the workflows' names in the order the workflows module lists them, in a module of their own", async () => {
    expect(await generated("src/generated/workflow-names.ts")).toBe(
      [
        "// Generated by jive-abstract-agentic-workflow from the diagrams in workflows/. Change them, never this file.",
        "",
        "/** The name of every workflow of this package, in the order its workflows module lists them. This module imports nothing. */",
        'export const workflowNames = ["matchAFunction", "decompileGame", "fullByteCheckEveryDay"] as const;',
        "",
      ].join("\n"),
    );
  });

  test.each([
    { name: "the decomp fixture", packageRoot: FIXTURE_PACKAGE },
    { name: "the limited-loop fixture", packageRoot: LIMITED_LOOP_PACKAGE },
    { name: "the template", packageRoot: TEMPLATE_PACKAGE },
  ])("the names module of $name imports nothing, so loading it loads none of the workflows' code", async ({ packageRoot }) => {
    const names = contentsOf(await compile({ packageRoot, maybeGitRemoteUrl: Option.none() }), "src/generated/workflow-names.ts");
    expect(new Bun.Transpiler({ loader: "ts" }).scan(names)).toEqual({ exports: ["workflowNames"], imports: [] });
  });

  test("a package whose manifest names no repository, as jive-abstract-library requires, names the one its git remote is", async () => {
    const files = await compile({ packageRoot: TEMPLATE_PACKAGE, maybeGitRemoteUrl: Option.some("git@github.com:acme/acme-workflows.git") });
    expect(contentsOf(files, "src/generated/sampleWorkflow.ts")).toContain(
      '  package: {"name":"jive-agentic-workflow-sample","version":"0.1.0","repository":"https://github.com/acme/acme-workflows"},',
    );
  });

  test("a repository the manifest names is the one its definitions name, whatever the git remote is", async () => {
    const files = await compile({ packageRoot: FIXTURE_PACKAGE, maybeGitRemoteUrl: Option.some("https://github.com/acme/elsewhere.git") });
    expect(contentsOf(files, "src/generated/matchAFunction.ts")).toContain('"repository":"https://github.com/example/workflows"');
  });

  test("each name is the name of the definition the workflows module lists at the same place", () => {
    expect(limitedLoopWorkflows.map((workflow) => workflow.name)).toEqual([...limitedLoopWorkflowNames]);
  });

  test("direct authoring and compilation give the same queue IDs and labels", () => {
    const direct = Workflow.make({
      ...answerAComment,
      name: "answerAComment",
      events: { task: { kind: "task", title: "a comment arrives" } },
      steps: (step) => ({
        answer,
        checkReply: step.code({
          activity: { kind: "decision", title: "Check the reply", description: "Check the draft before posting." },
          modelGroup: "checking",
          endStates: [{ id: "ok", label: "Approved" }, { id: "again", label: "Revise the draft" }, "givenUp"],
          run: checkReply.run,
        }),
      }),
      lines: [
        { from: { event: "task" }, to: { step: "answer" } },
        { from: { step: "answer", endState: "drafted" }, to: { step: "checkReply" } },
        { from: { step: "checkReply", endState: "ok" }, to: { end: "answered" } },
        { from: { step: "checkReply", endState: "again" }, to: { step: "answer" }, limit: { times: 2, giveUp: "givenUp" } },
        { from: { step: "checkReply", endState: "givenUp" }, to: { end: "unanswered" } },
      ],
    });
    expect(limitedLoopWorkflows[0].graph.lines).toEqual(direct.graph.lines);
  });

  test("standalone package steps keep their literal group and outcome types", async () => {
    expect(await typeErrorsOf(['step.agent({ ...draft, modelGroup: "drafting" });', 'Workflow.withOutcomeLabels(checkReply, { ok: "Declared" });'])).toEqual(
      [],
    );
    expect(
      await typeErrorsOf([
        "step.agent(draft);",
        'step.agent({ ...draft, modelGroup: "other" });',
        'step.agent({ ...draft, modelGroup: "checking" });',
        'Workflow.withOutcomeLabels(checkReply, { missing: "Undeclared" });',
      ]),
    ).toEqual([
      expect.stringContaining("Property 'modelGroup' is missing in type"),
      `Type '"other"' is not assignable to type '"drafting"'.`,
      `Type '"checking"' is not assignable to type '"drafting"'.`,
      expect.stringContaining("'missing' does not exist in type"),
    ]);
    const step = Workflow.stepsOf(commentTask, answerAComment.modelGroups);
    expect(step.agent({ endStates: ["drafted"], run: answer.run, modelGroup: "drafting" }).modelGroup).toBe("drafting");
  }, 60_000);

  test("lists Match a function before Decompile game, which runs it as a step", async () => {
    expect(await generated("src/generated/workflows.ts")).toBe(
      [
        "// Generated by jive-abstract-agentic-workflow from the diagrams in workflows/. Change them or the step code, never this file.",
        'import { matchAFunction } from "./matchAFunction";',
        'import { decompileGame } from "./decompileGame";',
        'import { fullByteCheckEveryDay } from "./fullByteCheckEveryDay";',
        "",
        "export { matchAFunction, decompileGame, fullByteCheckEveryDay };",
        "",
        "/** Every workflow of this package, each after the workflows of this package it runs as a step. */",
        "export const workflows = [matchAFunction, decompileGame, fullByteCheckEveryDay] as const;",
        "",
      ].join("\n"),
    );
  });

  test("compiles Match a function's loop into Workflow.make, one line per event and per step end state", async () => {
    expect(await generated("src/generated/matchAFunction.ts")).toBe(
      [
        "// Generated by jive-abstract-agentic-workflow from workflows/match-a-function.bpmn. Change the diagram or the step code, never this file.",
        'import { Workflow } from "@jive-sh/workflow-platform";',
        'import { decompile, learnFromBlocked, fitTheSource, build, behave } from "../index";',
        'import { matchAFunction as settings } from "../match-a-function";',
        "",
        "export const matchAFunction = Workflow.make({",
        '  name: "matchAFunction",',
        '  title: "Match a function",',
        "  ...settings,",
        '  package: {"name":"decomp-workflows-fixture","version":"0.1.0","repository":"https://github.com/example/workflows"},',
        "  events: {",
        '    "task": { kind: "task", title: "a function arrives" },',
        "  },",
        "  steps: (step) => ({",
        "    decompile: step.workflow({ workflow: decompile }),",
        "    learnFromBlocked,",
        "    fitTheSource: step.workflow({ workflow: fitTheSource }),",
        "    build: step.workflow({ workflow: build }),",
        "    behave: step.workflow({ workflow: behave }),",
        "  }),",
        "  lines: [",
        '    { from: { event: "task" }, to: { step: "decompile" } },',
        '    { from: { step: "decompile", endState: "matched" }, to: { step: "fitTheSource" } },',
        '    { from: { step: "decompile", endState: "no progress" }, to: { step: "learnFromBlocked" } },',
        '    { from: { step: "learnFromBlocked", endState: "nothing new" }, to: { end: "no progress" } },',
        '    { from: { step: "learnFromBlocked", endState: "found something new" }, to: { step: "decompile" } },',
        '    { from: { step: "fitTheSource", endState: "fitted" }, to: { step: "build" } },',
        '    { from: { step: "build", endState: "built" }, to: { step: "behave" } },',
        '    { from: { step: "behave", endState: "behaves" }, to: { end: "behaves" } },',
        "  ],",
        "});",
        "",
      ].join("\n"),
    );
  });

  test("compiles Decompile game's four events and its fan-out to Match a function's generated workflow", async () => {
    const contents = await generated("src/generated/decompileGame.ts");
    expect(contents).toContain('import { matchAFunction } from "./matchAFunction";');
    expect(contents).toContain(
      [
        "  events: {",
        '    "task": { kind: "task", title: "a program arrives" },',
        '    "change.builtFunctions": { kind: "change", title: "built functions changed", field: "builtFunctions" },',
        '    "change.matchedFunctions": { kind: "change", title: "matched functions changed", field: "matchedFunctions" },',
        '    "request": { kind: "request", title: "on request" },',
        "  },",
      ].join("\n"),
    );
    expect(contents).toContain("    findFunctions: step.workflow({ workflow: findFunctions }),");
    expect(contents).toContain('    matchAFunction: step.each({ workflow: matchAFunction, each: "functions" }),');
    expect(contents).toContain("    supplyWindowsCalls,\n    runInTheBrowser,");
    expect(contents).toContain('    { from: { step: "findFunctions", endState: "found" }, to: { step: "matchAFunction" } },');
    expect(contents).toContain('    { from: { step: "matchAFunction", endState: "ended" }, to: { end: "every function behaves" } },');
  });

  test("compiles a capped loop into a line with a limit, the same as the generated files the typecheck checks against @jive-sh/workflow-platform", async () => {
    const activity = activityOfGraph(limitedLoopWorkflows[0].graph);
    expect(activity.title).toBe("Answer a comment");
    expect(activity.steps).toMatchObject([
      { kind: "agent", title: "Draft a reply" },
      { kind: "decision", question: "Can it be posted?" },
    ]);
    const { graph } = limitedLoopWorkflows[0];
    expect(graph).toMatchObject({
      modelGroups: {
        drafting: {
          choices: [
            { resource: "primary", model: "claude-opus-5-6" },
            { resource: "reserve", model: "claude-opus-5-6" },
          ],
        },
      },
    });
    expect(graph.steps).toMatchObject([
      { id: "answer", modelGroup: "drafting", access: { resources: ["primary", "reserve"] } },
      { id: "checkReply", modelGroup: "checking", access: { resources: ["review"] } },
    ]);
    expect(graph.lines).toMatchObject([
      { from: { event: "task" }, guard: "a comment arrives" },
      { from: { step: "answer", endState: "drafted" }, guard: "Ready for review" },
      { from: { step: "checkReply", endState: "ok" }, to: { end: "answered" }, guard: "Approved" },
      { from: { step: "checkReply", endState: "again" }, to: { step: "answer" }, guard: "Revise the draft" },
      { from: { step: "checkReply", endState: "givenUp" }, to: { end: "unanswered" } },
    ]);
    const files = await compile({ packageRoot: LIMITED_LOOP_PACKAGE, maybeGitRemoteUrl: Option.none() });
    expect(files.map((file) => file.path)).toEqual(["src/generated/answerAComment.ts", "src/generated/workflows.ts", "src/generated/workflow-names.ts"]);
    for (const file of files) expect(await formatted(file)).toBe(readFileSync(join(LIMITED_LOOP_PACKAGE, file.path), "utf8"));
    expect(contentsOf(files, "src/generated/answerAComment.ts")).toContain(
      '    { from: { step: "checkReply", endState: "again" }, to: { step: "answer" }, limit: { times: 2, giveUp: "givenUp" } },',
    );
  });

  test("a parent's step doesn't end in an end state that a change event of the diagram it runs resumes", async () => {
    // Match a function resumes "no progress", so Decompile game's one step running it ends only in "behaves".
    const packageRoot = join(import.meta.dir, "../.scratch", Bun.randomUUIDv7());
    const change = (file: string, from: RegExp, to: string) => writeFileSync(file, readFileSync(file, "utf8").replace(from, to));
    try {
      cpSync(FIXTURE_PACKAGE, packageRoot, { recursive: true });
      change(
        join(packageRoot, "workflows/match-a-function.bpmn"),
        /(?=<\/bpmn:process>)/,
        [
          '<bpmn:startEvent id="sourceChanged" jive:kind="change" jive:field="source" jive:resumes="no progress"><bpmn:conditionalEventDefinition /></bpmn:startEvent>',
          '<bpmn:sequenceFlow id="toBackInLineAgain" sourceRef="sourceChanged" targetRef="backInLine" />\n',
        ].join("\n"),
      );
      change(join(packageRoot, "workflows/decompile-game.bpmn"), / jive:each="functions"|<bpmn:multiInstanceLoopCharacteristics.*\/>/g, "");
      const files = await compile({ packageRoot, maybeGitRemoteUrl: Option.none() });
      expect(contentsOf(files, "src/generated/decompileGame.ts")).toContain(
        '{ from: { step: "matchAFunction", endState: "behaves" }, to: { end: "every function behaves" } }',
      );
    } finally {
      rmSync(packageRoot, { recursive: true, force: true });
    }
  });

  /** Each wrote src/generated/matchAFunction.ts, and the last one written was the package's workflow. */
  test("fails on two diagrams that name one export, naming both, beside every other problem", async () => {
    const packageRoot = join(import.meta.dir, "../.scratch", Bun.randomUUIDv7());
    const workflows = join(packageRoot, "workflows");
    try {
      cpSync(FIXTURE_PACKAGE, packageRoot, { recursive: true });
      const diagram = readFileSync(join(workflows, "match-a-function.bpmn"), "utf8");
      const line = diagram.split("\n").findIndex((text) => text.includes("<bpmn:process ")) + 1;
      // The folder's first diagram.
      writeFileSync(join(workflows, "another-match.bpmn"), diagram.replace('<bpmn:process id="matchAFunction"', '\n<bpmn:process id="anotherMatch"'));
      writeFileSync(join(workflows, "match-once-more.bpmn"), diagram.replace('jive:end="behaves"', 'jive:end="behaved"'));
      const result = await Effect.runPromise(
        Effect.result(Effect.provide(compileWorkflowPackage({ packageRoot, maybeGitRemoteUrl: Option.none() }), [BunServices.layer, ModuleLoaderLive])),
      );
      const problems = Result.isFailure(result) && result.failure._tag === "WorkflowContractInvalid" ? result.failure.diagnostics.map(formatDiagnostic) : [];
      const says = `jive:export="matchAFunction" is the export of workflows/another-match.bpmn too, at line ${line + 1}: both would compile into src/generated/matchAFunction.ts, so each diagram names an export of its own`;
      expect(problems).toEqual([
        `workflows/match-a-function.bpmn:${line} (matchAFunction): ${says}`,
        `workflows/match-once-more.bpmn:${line} (matchAFunction): ${says}`,
        expect.stringMatching(/^workflows\/match-once-more\.bpmn:\d+ \(endBehaves\): the workflow has no end state "behaved"/),
      ]);
    } finally {
      rmSync(packageRoot, { recursive: true, force: true });
    }
  });

  test("compiles a timer with no fields: the platform creates its task from the task schema's defaults", async () => {
    const contents = await generated("src/generated/fullByteCheckEveryDay.ts");
    expect(contents).toContain('    "timer.1.day": { kind: "timer", title: "every day", everyMs: 86400000 },');
    expect(contents).toContain('    { from: { event: "timer.1.day" }, to: { step: "fullByteCheck" } },');
  });
});

describe("invalid package exports", () => {
  const { drafting, checking } = answerAComment.modelGroups;
  const [unassignedAgent, unassignedDecision] = [Struct.omit(answer, ["modelGroup"]), Struct.omit(checkReply, ["modelGroup"])];

  test.each([
    { name: "an agent without a group", step: "answer", change: { answer: unassignedAgent }, reason: "agent model group" },
    { name: "a decision without a group", step: "checkReply", change: { checkReply: unassignedDecision }, reason: "decision model group" },
    { name: "an unknown group", step: "answer", change: { answer: { ...answer, modelGroup: "unknown" } }, reason: "agent model group" },
    { name: "a decision group on an agent", step: "answer", change: { answer: { ...answer, modelGroup: "checking" } }, reason: "agent model group" },
    {
      name: "an agent group on a decision",
      step: "checkReply",
      change: { checkReply: { ...checkReply, modelGroup: "drafting" } },
      reason: "decision model group",
    },
    { name: "a group on ordinary code", step: "checkReply", change: { checkReply: { ...checkReply, activity: {} } }, reason: "cannot select" },
    {
      name: "a group without choices",
      step: "answer",
      reason: "at least one choice",
      change: { answerAComment: { ...answerAComment, modelGroups: { checking, drafting: { ...drafting, choices: [] } } } },
    },
    {
      name: "a choice without a model",
      step: "checkReply",
      reason: "model group checking",
      change: { answerAComment: { ...answerAComment, modelGroups: { drafting, checking: { ...checking, choices: [{ resource: "review" }] } } } },
    },
    {
      name: "a classifier on an agent",
      step: "answer",
      reason: "generative-inference",
      change: { answerAComment: { ...answerAComment, resources: { ...answerAComment.resources, primary: answerAComment.resources.review } } },
    },
    {
      name: "an undeclared model resource",
      step: "checkReply",
      reason: "review",
      change: { answerAComment: { ...answerAComment, resources: { primary: answerAComment.resources.primary, reserve: answerAComment.resources.reserve } } },
    },
    { name: "no outcomes", step: "answer", change: { answer: { ...answer, endStates: [] } }, reason: "endStates" },
    { name: "a blank ID", step: "answer", change: { answer: { ...answer, endStates: [" "] } }, reason: "endStates" },
    { name: "a repeated ID", step: "answer", change: { answer: { ...answer, endStates: ["drafted", "drafted"] } }, reason: "endStates" },
    { name: "a blank label", step: "answer", change: { answer: { ...answer, outcomeLabels: new Map([["drafted", " "]]) } }, reason: "outcomeLabels" },
    {
      name: "a label on an unknown ID",
      step: "answer",
      change: { answer: { ...answer, outcomeLabels: new Map([["missing", "Draft"]]) } },
      reason: "unknown outcome",
    },
    {
      name: "a label supplied by both code and BPMN",
      step: "checkReply",
      reason: "already has a label",
      change: { checkReply: { ...checkReply, outcomeLabels: new Map([["ok", "Approved"]]) } },
    },
  ])("reports the workflow and step for $name before emitting files", async ({ change, step, reason }) => {
    const exports = new Map(Object.entries({ answerAComment, commentTask, answer, checkReply, ...change }));
    const loader = Layer.succeed(ModuleLoader, {
      *loadExports() {
        return exports;
      },
    });
    const result = await Effect.runPromise(
      Effect.result(
        Effect.provide(compileWorkflowPackage({ packageRoot: LIMITED_LOOP_PACKAGE, maybeGitRemoteUrl: Option.none() }), [BunServices.layer, loader]),
      ),
    );
    const diagnostics = Result.isFailure(result) && result.failure._tag === "WorkflowContractInvalid" ? result.failure.diagnostics : [];
    expect(diagnostics.some(({ message }) => message.includes("answerAComment") && message.includes(step) && message.includes(reason))).toBe(true);
  });
});
