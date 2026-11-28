// Shaped like @jive-sh/workflow-platform's RunnableStep and WorkflowDefinition; that version isn't published yet.
import { functionTask } from "./match-a-function";

export { decompileGame, programTask } from "./decompile-game";
export { functionTask, matchAFunction } from "./match-a-function";

const runnable = <const Kind extends "code" | "agent", const EndState extends string>(input: {
  readonly kind: Kind;
  readonly endStates: ReadonlyArray<EndState>;
}) => ({
  ...input,
  run: function* () {
    return { endState: input.endStates[0] };
  },
});

const builtWorkflow = <const EndState extends string>(input: { readonly name: string; readonly endStates: ReadonlyArray<EndState> }) => ({
  ...input,
  task: functionTask,
  graph: { name: input.name },
});

export const decompile = builtWorkflow({ name: "decompile", endStates: ["matched", "no progress"] });
export const learnFromBlocked = runnable({ kind: "agent", endStates: ["nothing new", "found something new"] });
export const fitTheSource = builtWorkflow({ name: "fitTheSource", endStates: ["fitted"] });
export const build = builtWorkflow({ name: "build", endStates: ["built"] });
export const behave = builtWorkflow({ name: "behave", endStates: ["behaves"] });

export const findFunctions = builtWorkflow({ name: "findFunctions", endStates: ["found"] });
export const link = runnable({ kind: "code", endStates: ["linked"] });
export const supplyWindowsCalls = runnable({ kind: "agent", endStates: ["supplied"] });
export const runInTheBrowser = runnable({ kind: "agent", endStates: ["runs"] });
export const byteCoverage = runnable({ kind: "code", endStates: ["measured"] });
export const compositionProof = runnable({ kind: "code", endStates: ["proven"] });
export const fullByteCheck = runnable({ kind: "code", endStates: ["checked"] });
export const bankClosestTrials = runnable({ kind: "code", endStates: ["banked"] });

export const notAStep = "a plain string";
