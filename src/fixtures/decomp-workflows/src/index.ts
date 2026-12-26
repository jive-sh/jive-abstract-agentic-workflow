import { Workflow } from "@jive-sh/workflow-platform";
import { programTask } from "./decompile-game";
import { turnTask } from "./full-byte-check";
import { functionTask, inference } from "./match-a-function";

export { decompileGame, programTask } from "./decompile-game";
export { functionTask, matchAFunction } from "./match-a-function";

const coded = <const EndState extends string>(...endStates: readonly [EndState, ...EndState[]]) => ({
  ...Workflow.STEP_DEFAULTS,
  endStates,
  run: function* () {
    return Workflow.outcome(endStates[0]);
  },
});

const builtWorkflow = <const EndState extends string>(input: { readonly name: string; readonly endStates: readonly [EndState, ...EndState[]] }) =>
  Workflow.make({
    ...Workflow.WORKFLOW_DEFAULTS,
    ...input,
    task: functionTask,
    budgets: { agents: 0, cpu: 1 },
    events: { task: { ...Workflow.EVENT_DEFAULTS, kind: "task" } },
    steps: (step) => ({ work: step.code(coded(...input.endStates)) }),
    lines: [
      { ...Workflow.LINE_DEFAULTS, from: { event: "task" }, to: { step: "work" } },
      ...input.endStates.map((endState) => ({ ...Workflow.LINE_DEFAULTS, from: { step: "work", endState }, to: { end: endState } }) as const),
    ],
  });

export const decompile = builtWorkflow({ name: "decompile", endStates: ["matched", "no progress"] });
export const learnFromBlocked = Workflow.stepsWithModelsOf(functionTask, inference.modelGroups).agent({
  ...Workflow.STEP_DEFAULTS,
  modelGroup: "writing",
  endStates: ["nothing new", "found something new"],
  run: function* () {
    return Workflow.outcome("nothing new");
  },
});
export const fitTheSource = builtWorkflow({ name: "fitTheSource", endStates: ["fitted"] });
export const build = builtWorkflow({ name: "build", endStates: ["built"] });
export const behave = builtWorkflow({ name: "behave", endStates: ["behaves"] });

export const findFunctions = builtWorkflow({ name: "findFunctions", endStates: ["found"] });
const code = Workflow.stepsOf(programTask);
export const link = code.code(coded("linked"));
const program = Workflow.stepsWithModelsOf(programTask, inference.modelGroups);
export const supplyWindowsCalls = program.agent({
  ...Workflow.STEP_DEFAULTS,
  modelGroup: "writing",
  endStates: ["supplied"],
  run: function* () {
    return Workflow.outcome("supplied");
  },
});
export const runInTheBrowser = program.agent({
  ...Workflow.STEP_DEFAULTS,
  modelGroup: "writing",
  endStates: ["runs"],
  run: function* () {
    return Workflow.outcome("runs");
  },
});
export const byteCoverage = code.code(coded("measured"));
export const compositionProof = code.code(coded("proven"));
export const fullByteCheck = Workflow.stepsOf(turnTask).code(coded("checked"));
export const bankClosestTrials = code.code(coded("banked"));

export const notAStep = "a plain string";
