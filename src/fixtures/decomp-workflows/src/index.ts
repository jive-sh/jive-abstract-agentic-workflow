import { Workflow } from "@jive-sh/workflow-platform";
import { programTask } from "./decompile-game";
import { functionTask, inference } from "./match-a-function";

export { decompileGame, programTask } from "./decompile-game";
export { functionTask, matchAFunction } from "./match-a-function";

const runnable = <const EndState extends string>(input: { readonly kind: "code"; readonly endStates: readonly [EndState, ...EndState[]] }) => ({
  ...input,
  access: { services: [] },
  run: function* () {
    return { endState: input.endStates[0] };
  },
});

const builtWorkflow = <const EndState extends string>(input: { readonly name: string; readonly endStates: readonly [EndState, ...EndState[]] }) =>
  Workflow.make({
    ...input,
    task: functionTask,
    budgets: { agents: 0, cpu: 1 },
    events: { task: { kind: "task" } },
    steps: () => ({ work: runnable({ kind: "code", endStates: input.endStates }) }),
    lines: [
      { from: { event: "task" }, to: { step: "work" } },
      ...input.endStates.map((endState) => ({ from: { step: "work", endState }, to: { end: endState } }) as const),
    ],
  });

export const decompile = builtWorkflow({ name: "decompile", endStates: ["matched", "no progress"] });
export const learnFromBlocked = Workflow.stepsOf(functionTask, inference.modelGroups).agent({
  modelGroup: "writing",
  endStates: ["nothing new", "found something new"],
  run: function* () {
    return { endState: "nothing new" as const };
  },
});
export const fitTheSource = builtWorkflow({ name: "fitTheSource", endStates: ["fitted"] });
export const build = builtWorkflow({ name: "build", endStates: ["built"] });
export const behave = builtWorkflow({ name: "behave", endStates: ["behaves"] });

export const findFunctions = builtWorkflow({ name: "findFunctions", endStates: ["found"] });
export const link = runnable({ kind: "code", endStates: ["linked"] });
const program = Workflow.stepsOf(programTask, inference.modelGroups);
export const supplyWindowsCalls = program.agent({
  modelGroup: "writing",
  endStates: ["supplied"],
  run: function* () {
    return { endState: "supplied" as const };
  },
});
export const runInTheBrowser = program.agent({
  modelGroup: "writing",
  endStates: ["runs"],
  run: function* () {
    return { endState: "runs" as const };
  },
});
export const byteCoverage = runnable({ kind: "code", endStates: ["measured"] });
export const compositionProof = runnable({ kind: "code", endStates: ["proven"] });
export const fullByteCheck = runnable({ kind: "code", endStates: ["checked"] });
export const bankClosestTrials = runnable({ kind: "code", endStates: ["banked"] });

export const notAStep = "a plain string";
