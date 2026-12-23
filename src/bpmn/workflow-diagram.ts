import type { Option } from "effect";

/**
 * A BPMN workflow diagram as the validator reads it: its process and the flow elements a workflow is made of, each
 * with its element id and the line of the file it is written on. What each `jive:` attribute means is decided by the
 * validator; this only records what the file says.
 */
export interface WorkflowDiagram {
  readonly file: string;
  readonly process: Option.Option<DiagramProcess>;
  readonly nodes: ReadonlyArray<DiagramNode>;
  readonly flows: ReadonlyArray<DiagramFlow>;
}

interface Located {
  readonly id: string;
  readonly line: number;
  readonly name: Option.Option<string>;
}

/** The `bpmn:process`: `jive:export` names the workflow's settings, exported by the module `jive:module` names. */
export interface DiagramProcess extends Located {
  readonly exportName: Option.Option<string>;
  readonly modulePath: Option.Option<string>;
  /** What the workflow does, from the process's `bpmn:documentation` elements; none when it has none. */
  readonly documentation: Option.Option<string>;
}

export type StartEventDefinition = "message" | "conditional" | "timer" | "signal" | "none" | "other";

export type DiagramNode =
  | (Located & {
      readonly _tag: "StartEvent";
      readonly resource: Option.Option<string>;
      readonly eventTypes: Option.Option<string>;
      readonly definition: StartEventDefinition;
      /** For a timer start event: its `timeCycle`, an ISO 8601 repeating interval such as `R/P1D`. */
      readonly timeCycle: Option.Option<string>;
      readonly kind: Option.Option<string>;
      readonly schema: Option.Option<string>;
      readonly field: Option.Option<string>;
      /** For a change start event: the end state whose waiting flows it moves back onto its line. */
      readonly resumes: Option.Option<string>;
      /** For a list start event: the string field naming each item, and the end state of a task whose item left the list. */
      readonly key: Option.Option<string>;
      readonly leftAs: Option.Option<string>;
      /** For a timer start event: the export of `src/index.ts` holding its turn task's fields, as stored. */
      readonly turn: Option.Option<string>;
    })
  | (Located & {
      readonly _tag: "Activity";
      readonly documentation: Option.Option<string>;
      /** The BPMN element, such as `bpmn:ServiceTask`, `bpmn:Task` or `bpmn:CallActivity`. */
      readonly bpmnType: string;
      readonly multiInstance: "none" | "parallel" | "sequential";
      readonly kind: Option.Option<string>;
      readonly exportName: Option.Option<string>;
      readonly each: Option.Option<string>;
      /** For a sub-workflow step: the fields, separated by spaces, copied from the sub-workflow's task onto this one when it ends. */
      readonly returns: Option.Option<string>;
      /** For a `jive:each` step: the list field each sub-workflow task's fields are appended to when it ends in `collectWhen`. */
      readonly collect: Option.Option<string>;
      readonly collectWhen: Option.Option<string>;
    })
  | (Located & { readonly _tag: "ExclusiveGateway"; readonly ends: Option.Option<string> })
  | (Located & { readonly _tag: "EndEvent"; readonly end: Option.Option<string> })
  /** A flow element a workflow can't run yet, such as a parallel gateway or an intermediate event. */
  | (Located & { readonly _tag: "Unsupported"; readonly bpmnType: string });

export interface DiagramFlow extends Located {
  readonly guard: Option.Option<string>;
  readonly sourceId: string;
  readonly targetId: string;
  /** On a flow out of a step's end state: how many times a flow may travel it (`jive:limit`), then the end state it leaves through instead (`jive:giveUp`). */
  readonly limit: Option.Option<string>;
  readonly giveUp: Option.Option<string>;
}
