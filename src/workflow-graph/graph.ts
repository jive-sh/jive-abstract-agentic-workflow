import { everySubWorkflowTaskEnded } from "@jive-sh/workflow-platform";
import type { Option } from "effect";
import type { ExportedValue } from "../definitions/definitions";

/**
 * A validated workflow: the events that start its flows, its steps, and the lines between them. Every line becomes one
 * of the platform's queues, and each event and each (step, end state) pair has exactly one line out of it.
 */
export interface WorkflowGraph {
  readonly title: Option.Option<string>;
  readonly source: string;
  readonly workflow: { readonly exportName: string; readonly modulePath: string };
  readonly endStates: ReadonlyArray<string>;
  readonly events: ReadonlyArray<WorkflowEvent>;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly lines: ReadonlyArray<WorkflowLine>;
  /** What the workflow does, from its process's `bpmn:documentation`: the platform graph's `description`. */
  readonly description: Option.Option<string>;
}

export interface EventSource {
  readonly resource: string;
  readonly eventTypes: readonly string[];
}

/** A task event's id is `task`, or its start event's element id when the diagram has several (`taskEventIdOf`); a request event's is always `request`. */
export type WorkflowEvent = { readonly title: Option.Option<string> } & (
  | { readonly kind: "task" | "request"; readonly id: string; readonly line: number; readonly source: Option.Option<EventSource> }
  | { readonly kind: "change"; readonly id: string; readonly field: string; readonly resumes: Option.Option<string>; readonly line: number }
  /** `turn` names the export of `src/index.ts` holding its turn task's fields; none makes the turn from the schema's defaults. */
  | { readonly kind: "timer"; readonly id: string; readonly everyMs: number; readonly turn: Option.Option<string>; readonly line: number }
  /** One task per item of a declared list, which a sync step (`step.syncList`) keeps in step; its id is always "list". */
  | { readonly kind: "list"; readonly id: string; readonly key: string; readonly leftAs: string; readonly line: number }
);

interface StepCommon {
  readonly exportName: string;
  readonly label: string;
  /** Only labels supplied by the diagram. The imported step already carries its inline labels. */
  readonly diagramLabels: ReadonlyMap<string, string>;
  readonly endStates: ReadonlyArray<string>;
  readonly line: number;
}

type Runnable = Extract<ExportedValue, { _tag: "RunnableStep" }>;

export type WorkflowStep =
  | (StepCommon & Pick<Runnable, "kind" | "maybeModelGroup" | "maybeActivityKind" | "outcomeLabels">)
  | (StepCommon & {
      readonly kind: "workflow";
      readonly description: Option.Option<string>;
      /** Whether the sub-workflow is compiled from another diagram in this package, or exported built by `src/index.ts`. */
      readonly definedBy: "diagram" | "index";
      /** With `each <field>`: one task of the sub-workflow per entry of the task's list field. */
      readonly each: Option.Option<string>;
      /** The sub-workflow's end states that one of its change events resumes: the step waits there, so no line leaves one. */
      readonly resumedEndStates: ReadonlyArray<string>;
      /** The fields copied from the sub-workflow's task onto this one when its end ends the step (`jive:returns`). */
      readonly returns: ReadonlyArray<string>;
      /**
       * With `each`: each sub-workflow task that ends in `endState` has its fields appended to the list field `into` as it
       * ends (`jive:collect` and `jive:collectWhen`), which starts this task's change events on `into`.
       */
      readonly collect: Option.Option<{ readonly endState: string; readonly into: string }>;
    });

export type LineSource = { readonly _tag: "Event"; readonly event: string } | { readonly _tag: "StepEnd"; readonly step: string; readonly endState: string };

export type LineTarget = { readonly _tag: "Step"; readonly step: string } | { readonly _tag: "WorkflowEnd"; readonly endState: string };

/**
 * A cap on a line out of a step's end state, the platform's `LineLimit`: after a flow has travelled the line `times`
 * times, the step's next end in that state leaves through `giveUp`, another of the step's end states, instead.
 */
export interface LineLimit {
  readonly times: number;
  readonly giveUp: string;
}

export interface WorkflowLine {
  readonly from: LineSource;
  readonly to: LineTarget;
  readonly limit: Option.Option<LineLimit>;
  /** The diagram line of the element the line leads into. */
  readonly line: number;
}

export const EACH_STEP_END_STATE = everySubWorkflowTaskEnded;

export const MILLISECONDS_PER = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 } as const;
