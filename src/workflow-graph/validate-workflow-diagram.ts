import { modelGroupDeclarationProblems } from "@jive-sh/workflow-platform";
import { Array as Arr, Option, Predicate, Record, Result, Schema, SchemaIssue } from "effect";
import type { DiagramFlow, DiagramNode, DiagramProcess, WorkflowDiagram } from "../bpmn/workflow-diagram";
import type { ExportedValue, PackageDefinitions } from "../definitions/definitions";
import type { Diagnostic } from "../diagnostic";
import {
  EACH_STEP_END_STATE,
  type LineLimit,
  type LineTarget,
  MILLISECONDS_PER,
  type WorkflowEvent,
  type WorkflowGraph,
  type WorkflowLine,
  type WorkflowStep,
} from "./graph";
import { eventIdProblem, taskEventIdOf } from "./task-event-id";

type Node<Tag extends DiagramNode["_tag"]> = Extract<DiagramNode, { _tag: Tag }>;
type WorkflowSettings = Extract<ExportedValue, { _tag: "WorkflowSettings" }>;
type StepKind = WorkflowStep["kind"];

/** The step an activity runs, once resolved. */
interface ResolvedStep {
  readonly step: WorkflowStep;
  readonly node: Node<"Activity">;
  /** Filled in from the guards on the flows out of the step. */
  readonly diagramLabels: Map<string, string>;
}

/** The workflow a diagram's process defines: the settings it names, and where they are exported. */
interface ResolvedWorkflow {
  readonly process: DiagramProcess;
  readonly exportName: string;
  readonly modulePath: string;
  readonly settings: WorkflowSettings;
}

const list = (values: ReadonlyArray<string>): string => values.map((value) => `"${value}"`).join(", ");

/** The BPMN start event each `jive:kind` of event is drawn as. */
const START_EVENT_OF_KIND = { task: "message", change: "conditional", timer: "timer", request: "signal", list: "message" } as const;

/** The BPMN element each kind of step is drawn as. */
const ACTIVITY_OF_KIND: Readonly<Record<StepKind, string>> = { code: "bpmn:ServiceTask", agent: "bpmn:Task", workflow: "bpmn:CallActivity" };

const formatIssue = SchemaIssue.makeFormatterDefault();

/** How a `timeCycle` writes each period, around its count: `R/PT30M` is every 30 minutes. */
const TIME_CYCLES = [
  { unit: "week", before: "R/P", after: "W" },
  { unit: "day", before: "R/P", after: "D" },
  { unit: "hour", before: "R/PT", after: "H" },
  { unit: "minute", before: "R/PT", after: "M" },
  { unit: "second", before: "R/PT", after: "S" },
] as const;

const periodOf = (timeCycle: string) =>
  Arr.findFirst(TIME_CYCLES, ({ unit, before, after }) => {
    const count = timeCycle.slice(before.length, -after.length);
    return timeCycle === before + count + after && /^\d+$/.test(count) ? Option.some({ unit, count: Number(count) }) : Option.none();
  });

/** The one item of a list that holds exactly one. */
const only = <A>(items: ReadonlyArray<A>): Option.Option<A> => (items.length === 1 ? Arr.head(items) : Option.none());

/**
 * Checks a BPMN workflow diagram against the definitions its package exports and, when every check passes, returns
 * the workflow graph it defines. Every element binds to an export by its `jive:` attributes, never by its name. All
 * problems are reported, each with the element id and line that cause it.
 */
export const validateWorkflowDiagram = (input: {
  readonly diagram: WorkflowDiagram;
  readonly definitions: PackageDefinitions;
}): Result.Result<WorkflowGraph, ReadonlyArray<Diagnostic>> => {
  const { diagram, definitions } = input;
  const diagnostics: Array<Diagnostic> = [];
  const report = (at: { readonly id: string; readonly line: number }, message: string) =>
    diagnostics.push({ file: diagram.file, line: at.line, element: at.id, message });
  const nodesById = new Map(diagram.nodes.map((node) => [node.id, node]));
  const nodeAt = (id: string) => Option.fromUndefinedOr(nodesById.get(id));
  const outgoing = (id: string) => diagram.flows.filter((flow) => flow.sourceId === id);
  const incoming = (id: string) => diagram.flows.filter((flow) => flow.targetId === id);

  const maybeResolved = resolveWorkflow({ diagram, definitions, report });
  const maybeWorkflow = Option.map(maybeResolved, ({ settings }) => settings);
  const workflowName = Option.getOrElse(
    Option.flatMap(diagram.process, (process) => process.exportName),
    () => diagram.file,
  );
  const taskFields = () => Option.map(maybeWorkflow, (workflow) => workflow.task.fields);

  const indexExport = (exportName: string) => Option.fromUndefinedOr(definitions.indexExports.get(exportName));
  /** A workflow another diagram of this package defines wins over an export of the same name, since it is built from it. */
  const exportForStep = (
    exportName: string,
  ): Option.Option<
    ExportedValue | { readonly _tag: "DiagramWorkflow"; readonly endStates: ReadonlyArray<string>; readonly resumedEndStates: ReadonlyArray<string> }
  > => {
    return Option.match(Option.fromUndefinedOr(definitions.diagramWorkflows.get(exportName)), {
      onNone: () => indexExport(exportName),
      onSome: (diagramWorkflow) => Option.some({ _tag: "DiagramWorkflow", ...diagramWorkflow }),
    });
  };

  const stepsByNode = new Map<string, ResolvedStep>();
  const stepsByExport = new Map<string, ResolvedStep>();
  const stepAt = (nodeId: string) => Option.fromUndefinedOr(stepsByNode.get(nodeId));
  const resolveStep = (node: Node<"Activity">): void => {
    if (Option.isNone(node.kind) || Option.isNone(node.exportName)) {
      report(node, `this step has no jive:kind and jive:export, so nothing runs it: jive:kind is "code", "agent" or "workflow"`);
      return;
    }
    const boundKind = node.kind.value;
    if (boundKind !== "code" && boundKind !== "agent" && boundKind !== "workflow") {
      report(node, `jive:kind="${boundKind}" isn't a kind of step: it is "code", "agent" or "workflow"`);
      return;
    }
    if (node.bpmnType !== ACTIVITY_OF_KIND[boundKind]) {
      report(node, `a jive:kind="${boundKind}" step is drawn as ${ACTIVITY_OF_KIND[boundKind]}; this one is ${node.bpmnType}`);
      return;
    }
    const exportName = node.exportName.value;
    const maybeExisting = Option.fromUndefinedOr(stepsByExport.get(exportName));
    if (Option.isSome(maybeExisting)) {
      const existing = maybeExisting.value.node;
      report(node, `the step ${exportName} is already element ${existing.id} at line ${existing.line}; a step appears once in a workflow`);
      return;
    }
    const maybeExported = exportForStep(exportName);
    if (Option.isNone(maybeExported)) {
      report(node, `${definitions.indexModulePath} exports nothing named ${exportName}, and no diagram in this package defines a workflow by that name`);
      return;
    }
    const exported = maybeExported.value;
    if (exported._tag === "NotADefinition") {
      report(node, `${workflowName}: export ${exportName} isn't a step or workflow definition: ${exported.reason}`);
      return;
    }
    if (exported._tag === "TaskSchema") {
      report(node, `export ${exportName} is a task schema, not a step or workflow`);
      return;
    }
    if (exported._tag === "WorkflowSettings") {
      report(node, `export ${exportName} is a workflow's settings, but no diagram in this package compiles them into a workflow`);
      return;
    }
    const exportedKind = exported._tag === "RunnableStep" ? exported.kind : "workflow";
    if (exportedKind !== boundKind) {
      const exportedDescription = exportedKind === "workflow" ? "a workflow" : exportedKind === "agent" ? "an agent step" : "a code step";
      report(node, `this step is bound as ${boundKind}, but the export ${exportName} is ${exportedDescription}`);
      return;
    }
    if (exported._tag === "RunnableStep" && Option.isSome(maybeWorkflow)) {
      // A turn settles an inputs gate's fingerprint only by ending in one of these, so one the workflow can't end in
      // never settles it, and every turn does the work again.
      const unknown = exported.inputsSettledBy.filter((endState) => !maybeWorkflow.value.endStates.includes(endState));
      if (unknown.length > 0) {
        report(node, `${exportName} is settled by ${list(unknown)}, which the workflow doesn't end in; it declares ${list(maybeWorkflow.value.endStates)}`);
        return;
      }
    }
    if (exported._tag === "RunnableStep" && Option.isSome(maybeWorkflow)) {
      const declared = Object.keys(maybeWorkflow.value.resources);
      const undeclared = exported.resources.filter((name) => !declared.includes(name));
      if (undeclared.length > 0) {
        report(
          node,
          `${workflowName} › ${exportName} uses the resource ${list(undeclared)}, which the workflow doesn't declare; it declares ${declared.length === 0 ? "none" : list(declared)}`,
        );
        return;
      }
    }
    if (node.multiInstance === "sequential") {
      report(node, "a sequential multi-instance step isn't supported yet: one task per list entry is a parallel multi-instance call activity");
      return;
    }
    if (Option.isSome(node.each) !== (node.multiInstance === "parallel")) {
      report(
        node,
        Option.isSome(node.each)
          ? "jive:each makes one task per list entry, so the call activity is drawn as parallel multi-instance"
          : "a parallel multi-instance call activity names the list field it runs over in jive:each",
      );
      return;
    }
    const returns = Option.match(node.returns, { onNone: () => [], onSome: (text) => text.split(/\s+/).filter((field) => field !== "") });
    if (returns.length > 0) {
      if (exported._tag === "RunnableStep" || Option.isSome(node.each)) {
        report(node, "jive:returns copies a sub-workflow task's fields onto this task when it ends, so only a workflow step without jive:each has it");
        return;
      }
      const maybeParentFields = taskFields();
      const maybeChildFields = exported._tag === "BuiltWorkflow" ? Option.some(exported.task.fields) : Option.none();
      for (const field of returns) {
        if (Option.isSome(maybeParentFields) && !maybeParentFields.value.has(field)) {
          report(node, `jive:returns names "${field}", which the workflow's task doesn't have; its fields are ${list([...maybeParentFields.value.keys()])}`);
          return;
        }
        if (Option.isSome(maybeChildFields) && !maybeChildFields.value.has(field)) {
          report(node, `jive:returns names "${field}", which ${exportName}'s task doesn't have; its fields are ${list([...maybeChildFields.value.keys()])}`);
          return;
        }
      }
    }
    const maybeEach = node.each;
    if (Option.isSome(maybeEach)) {
      if (exported._tag === "RunnableStep") {
        report(node, `only a workflow step can run each entry of a list; ${exportName} is a ${exported.kind} step`);
        return;
      }
      const maybeFields = taskFields();
      if (Option.isSome(maybeFields)) {
        const maybeField = Option.fromUndefinedOr(maybeFields.value.get(maybeEach.value));
        if (Option.isNone(maybeField)) {
          report(node, `the workflow's task has no field "${maybeEach.value}"; its fields are ${list([...maybeFields.value.keys()])}`);
          return;
        }
        if (!maybeField.value.list) {
          report(node, `the task field "${maybeEach.value}" isn't a list, so jive:each can't make one task per entry`);
          return;
        }
      }
    }
    let maybeCollect: Option.Option<{ readonly endState: string; readonly into: string }> = Option.none();
    if (Option.isSome(node.collect) || Option.isSome(node.collectWhen)) {
      if (Option.isNone(node.collect) || Option.isNone(node.collectWhen)) {
        report(
          node,
          "jive:collect names the list field and jive:collectWhen the sub-workflow's end state whose tasks it collects, so a step has both or neither",
        );
        return;
      }
      if (Option.isNone(maybeEach)) {
        report(node, "jive:collect appends each sub-workflow task's fields to a list as it ends, so only a step with jive:each has it");
        return;
      }
      const into = node.collect.value;
      const endState = node.collectWhen.value;
      const maybeFields = taskFields();
      if (Option.isSome(maybeFields)) {
        const maybeField = Option.fromUndefinedOr(maybeFields.value.get(into));
        if (Option.isNone(maybeField)) {
          report(node, `jive:collect names "${into}", which the workflow's task doesn't have; its fields are ${list([...maybeFields.value.keys()])}`);
          return;
        }
        if (!maybeField.value.list) {
          report(node, `the task field "${into}" isn't a list, so jive:collect can't append to it`);
          return;
        }
      }
      if (exported._tag !== "RunnableStep" && !exported.endStates.includes(endState)) {
        report(node, `jive:collectWhen names "${endState}", which isn't an end state of ${exportName}; its end states are ${list([...exported.endStates])}`);
        return;
      }
      maybeCollect = Option.some({ endState, into });
    }
    const diagramLabels = new Map<string, string>();
    const common = { exportName, label: Option.getOrElse(node.name, () => exportName), line: node.line, diagramLabels };
    const step: WorkflowStep =
      exported._tag === "RunnableStep"
        ? {
            ...common,
            kind: exported.kind,
            endStates: exported.endStates,
            outcomeLabels: exported.outcomeLabels,
            maybeModelGroup: exported.maybeModelGroup,
            maybeActivityKind: exported.maybeActivityKind,
          }
        : {
            ...common,
            kind: "workflow",
            description: node.documentation,
            definedBy: exported._tag === "DiagramWorkflow" ? "diagram" : "index",
            each: maybeEach,
            endStates: Option.isSome(maybeEach) ? [EACH_STEP_END_STATE] : exported.endStates,
            resumedEndStates: Option.isSome(maybeEach) ? [] : exported.resumedEndStates,
            returns,
            collect: maybeCollect,
          };
    if (step.endStates.length === 0) {
      report(node, `${workflowName}: step ${exportName} has no outcomes`);
      return;
    }
    if (step.kind !== "workflow") {
      for (const id of step.outcomeLabels.keys()) {
        if (!step.endStates.includes(id)) report(node, `${workflowName}: step ${exportName} labels unknown outcome "${id}"`);
      }
    }
    const resolved: ResolvedStep = { step, node, diagramLabels };
    stepsByNode.set(node.id, resolved);
    stepsByExport.set(exportName, resolved);
  };

  /** How many start events are task events, which decides the id each one's event takes (`taskEventIdOf`). */
  const taskStartEvents = diagram.nodes.filter((node) => node._tag === "StartEvent" && Option.contains(node.kind, "task")).length;

  const resolveEvent = (node: Node<"StartEvent">): Option.Option<WorkflowEvent> => {
    const maybeTitle = node.name;
    if (Option.isSome(maybeTitle) && !maybeTitle.value.trim()) report(node, `${workflowName}: a start event's name cannot be blank`);
    if (Option.isNone(node.kind)) {
      report(node, `this start event has no jive:kind, so no event starts it: jive:kind is "task", "change", "timer" or "request"`);
      return Option.none();
    }
    const kind = node.kind.value;
    if (kind !== "task" && kind !== "change" && kind !== "timer" && kind !== "request" && kind !== "list") {
      report(node, `jive:kind="${kind}" isn't an event: a start event's jive:kind is "task", "change", "timer", "request" or "list"`);
      return Option.none();
    }
    if (node.definition !== START_EVENT_OF_KIND[kind]) {
      report(
        node,
        `a jive:kind="${kind}" start event is a ${START_EVENT_OF_KIND[kind]} start event; this one is ${node.definition === "none" ? "a plain" : node.definition === "other" ? "another kind of" : `a ${node.definition}`} start event`,
      );
      return Option.none();
    }
    if (kind !== "timer" && Option.isSome(node.turn)) {
      report(
        node,
        `jive:turn names the fields of the task a timer's turn starts, so only a jive:kind="timer" start event has it; this one is jive:kind="${kind}"`,
      );
      return Option.none();
    }
    if (kind !== "change" && Option.isSome(node.resumes)) {
      report(
        node,
        `jive:resumes moves a task's waiting flows back when a field changes, so only a jive:kind="change" start event has it; this one is jive:kind="${kind}"`,
      );
      return Option.none();
    }
    const maybeSource = Option.map(Option.all([node.resource, node.eventTypes]), ([resource, names]) => ({
      resource: resource.trim(),
      eventTypes: names.split(/\s+/).filter(Boolean),
    }));
    if (
      (Option.isSome(node.resource) || Option.isSome(node.eventTypes)) &&
      ((kind !== "task" && kind !== "request") || Option.isNone(maybeSource) || !maybeSource.value.resource || !maybeSource.value.eventTypes.length)
    ) {
      report(node, "only a task or request start event accepts a source, with both jive:resource and jive:eventTypes");
      return Option.none();
    }
    switch (kind) {
      case "task": {
        if (Option.isNone(node.schema)) {
          report(node, "a task start event names the workflow's task schema in jive:schema");
          return Option.none();
        }
        const schemaExport = node.schema.value;
        const maybeExported = indexExport(schemaExport);
        if (Option.isNone(maybeExported) || maybeExported.value._tag !== "TaskSchema") {
          report(node, `${definitions.indexModulePath} exports no task schema named ${schemaExport}`);
          return Option.none();
        }
        if (Option.isSome(maybeWorkflow) && maybeExported.value.fieldsSchema !== maybeWorkflow.value.fieldsSchema) {
          report(node, `${schemaExport} isn't the task schema of this workflow, whose settings name another`);
          return Option.none();
        }
        const id = taskEventIdOf({ element: node.id, taskStartEvents });
        const maybeIdProblem = taskStartEvents > 1 ? eventIdProblem(id) : Option.none();
        if (Option.isSome(maybeIdProblem)) {
          report(node, `with more than one task start event, each task event takes its element's id, and this one can't: ${maybeIdProblem.value}`);
          return Option.none();
        }
        return Option.some({ kind: "task", id, title: maybeTitle, line: node.line, source: maybeSource });
      }
      case "change": {
        if (Option.isNone(node.field)) {
          report(node, "a change start event names the task field it watches in jive:field");
          return Option.none();
        }
        const field = node.field.value;
        const maybeFields = taskFields();
        if (Option.isSome(maybeFields) && !maybeFields.value.has(field)) {
          report(node, `the workflow's task has no field "${field}"; its fields are ${list([...maybeFields.value.keys()])}`);
          return Option.none();
        }
        if (Option.isSome(node.resumes) && Option.isSome(maybeWorkflow) && !maybeWorkflow.value.endStates.includes(node.resumes.value)) {
          report(
            node,
            `jive:resumes names the end state "${node.resumes.value}", which the workflow doesn't declare; it declares ${list(maybeWorkflow.value.endStates)}`,
          );
          return Option.none();
        }
        return Option.some({ kind: "change", id: `change.${field}`, title: maybeTitle, field, resumes: node.resumes, line: node.line });
      }
      case "timer": {
        const maybePeriod = Option.flatMap(node.timeCycle, periodOf);
        if (Option.isNone(maybePeriod)) {
          report(
            node,
            `a timer start event repeats on a timeCycle such as R/P1D, R/PT6H, R/PT30M, R/PT30S or R/P1W; this one has ${Option.match(node.timeCycle, { onNone: () => "none", onSome: (text) => `"${text}"` })}`,
          );
          return Option.none();
        }
        const decodeTurn = (fields: unknown) =>
          Option.map(maybeWorkflow, (workflow) => Schema.decodeUnknownResult(workflow.fieldsSchema)(fields, { onExcessProperty: "error" }));
        if (Option.isSome(node.turn)) {
          const turnExport = node.turn.value;
          const maybeExported = indexExport(turnExport);
          if (Option.isNone(maybeExported)) {
            report(node, `${definitions.indexModulePath} exports nothing named ${turnExport}, which jive:turn names as the timer's turn fields`);
            return Option.none();
          }
          const exported = maybeExported.value;
          if (exported._tag !== "NotADefinition" || !Predicate.isObject(exported.value)) {
            report(node, `jive:turn names ${turnExport}, which isn't an object of the turn task's fields`);
            return Option.none();
          }
          const maybeFromTurn = decodeTurn(exported.value);
          if (Option.isSome(maybeFromTurn) && Result.isFailure(maybeFromTurn.value)) {
            report(node, `the task schema can't make the timer's turn task from ${turnExport}: ${formatIssue(maybeFromTurn.value.failure.issue)}`);
            return Option.none();
          }
        } else {
          const maybeFromDefaults = decodeTurn({});
          if (Option.isSome(maybeFromDefaults) && Result.isFailure(maybeFromDefaults.value)) {
            report(
              node,
              `a timer creates its task from the task schema's defaults, so every field needs one, or jive:turn names an export holding the turn task's fields; decoding {} fails: ${formatIssue(maybeFromDefaults.value.failure.issue)}`,
            );
            return Option.none();
          }
        }
        const { count, unit } = maybePeriod.value;
        return Option.some({
          kind: "timer",
          title: maybeTitle,
          id: `timer.${count}.${unit}`,
          everyMs: count * MILLISECONDS_PER[unit],
          turn: node.turn,
          line: node.line,
        });
      }
      case "request":
        return Option.some({ kind: "request", id: "request", title: maybeTitle, line: node.line, source: maybeSource });
      case "list": {
        if (Option.isNone(node.key) || Option.isNone(node.leftAs)) {
          report(
            node,
            "a list start event names the field that keys its items in jive:key, and the end state of a task whose item left the list in jive:leftAs",
          );
          return Option.none();
        }
        const key = node.key.value;
        const maybeFields = taskFields();
        if (Option.isSome(maybeFields) && !maybeFields.value.has(key)) {
          report(node, `the workflow's task has no field "${key}"; its fields are ${list([...maybeFields.value.keys()])}`);
          return Option.none();
        }
        if (Option.isSome(maybeWorkflow) && !maybeWorkflow.value.endStates.includes(node.leftAs.value)) {
          report(
            node,
            `jive:leftAs names the end state "${node.leftAs.value}", which the workflow doesn't declare; it declares ${list(maybeWorkflow.value.endStates)}`,
          );
          return Option.none();
        }
        return Option.some({ kind: "list", id: "list", title: maybeTitle, key, leftAs: node.leftAs.value, line: node.line });
      }
    }
  };

  const events: Array<{ readonly event: WorkflowEvent; readonly node: Node<"StartEvent"> }> = [];
  for (const node of diagram.nodes) {
    switch (node._tag) {
      case "Activity":
        resolveStep(node);
        break;
      case "StartEvent": {
        for (const flow of incoming(node.id)) report(flow, `a flow can't lead into the start event ${node.id}`);
        const maybeEvent = resolveEvent(node);
        if (Option.isNone(maybeEvent)) break;
        const event = maybeEvent.value;
        const maybeDuplicate = Arr.findFirst(events, (other) => other.event.id === event.id);
        if (Option.isSome(maybeDuplicate)) {
          const other = maybeDuplicate.value;
          // A task event that took its element's id is the one to rename; every other event's id comes from its attributes.
          const maybeRenamable = Arr.findFirst([{ event, node }, other], (each) => each.event.kind === "task" && taskStartEvents > 1);
          if (Option.isNone(maybeRenamable)) {
            report(node, `the start event ${other.node.id} already starts a flow on the same event`);
            break;
          }
          const renamable = maybeRenamable.value.node;
          const clashing = renamable === node ? other.node : node;
          report(
            renamable,
            `the start event ${clashing.id} at line ${clashing.line} compiles to the event "${event.id}" too; with more than one task start event, each task event takes its element's id, so give this one another`,
          );
          break;
        }
        events.push({ event, node });
        break;
      }
      case "EndEvent":
        if (Option.isNone(node.end)) report(node, "this end event has no jive:end naming which of the workflow's end states a task reaches");
        else if (Option.isSome(maybeWorkflow) && !maybeWorkflow.value.endStates.includes(node.end.value)) {
          report(node, `the workflow has no end state "${node.end.value}"; it declares ${list(maybeWorkflow.value.endStates)}`);
        }
        for (const flow of outgoing(node.id)) report(flow, `a flow can't leave the end event ${node.id}`);
        break;
      case "ExclusiveGateway":
        if (Option.isNone(node.ends) && outgoing(node.id).length !== 1) {
          report(
            node,
            "this gateway has no jive:ends, so it only joins flows and has one flow out; a decision names the step whose end states it branches on in jive:ends",
          );
        }
        break;
      case "Unsupported":
        report(
          node,
          `${node.bpmnType} isn't supported in a workflow yet: a workflow is start events, tasks, call activities, exclusive gateways and end events`,
        );
        break;
    }
  }

  if (Option.isSome(maybeResolved)) {
    const {
      process,
      settings: { resources, modelGroups, invalidGroups },
    } = maybeResolved.value;
    const steps = [...stepsByExport.values()].flatMap(({ step, node }) => (step.kind === "workflow" ? [] : [{ step, node }]));
    const usersOf = (group: string) => steps.filter(({ step }) => Option.contains(step.maybeModelGroup, group));
    const declarationProblems = modelGroupDeclarationProblems({
      resources,
      modelGroups,
      steps: steps
        .filter(({ step }) => !Option.exists(step.maybeModelGroup, (group) => invalidGroups.has(group)))
        .map(({ step: { exportName, kind, maybeActivityKind, maybeModelGroup } }) => ({ id: exportName, kind, maybeActivityKind, maybeModelGroup })),
    });
    const problems = [
      // The platform names the step a problem is in, or else the group.
      ...declarationProblems.map((problem) => ({
        message: problem.message,
        affected: Option.match(problem.maybeStep, {
          onNone: () => Option.toArray(problem.maybeGroup).flatMap(usersOf),
          onSome: (id) => steps.filter(({ step }) => step.exportName === id),
        }),
      })),
      ...[...invalidGroups].map(([group, reason]) => ({ message: `model group ${group}: ${reason}`, affected: usersOf(group) })),
    ];
    for (const { message, affected } of problems) {
      if (affected.length === 0) report(process, `${workflowName}: ${message}`);
      for (const { step, node } of affected) report(node, `${workflowName} › ${step.exportName}: ${message}`);
    }
  }

  /** Where a flow leads, passing through gateways that only join flows. */
  const targetOf = (flow: DiagramFlow, joinsPassed: ReadonlySet<string> = new Set()): Option.Option<LineTarget> => {
    const maybeNode = nodeAt(flow.targetId);
    if (Option.isNone(maybeNode)) return Option.none();
    const node = maybeNode.value;
    switch (node._tag) {
      case "Activity":
        return Option.map(stepAt(node.id), ({ step }) => ({ _tag: "Step", step: step.exportName }));
      case "EndEvent":
        return Option.map(node.end, (endState) => ({ _tag: "WorkflowEnd", endState }));
      case "ExclusiveGateway": {
        if (Option.isSome(node.ends)) return Option.none();
        const maybeNext = only(outgoing(node.id));
        if (Option.isNone(maybeNext)) return Option.none();
        if (joinsPassed.has(node.id)) {
          report(node, "these gateways only join flows and lead back to themselves without a step in between");
          return Option.none();
        }
        return targetOf(maybeNext.value, new Set([...joinsPassed, node.id]));
      }
      case "StartEvent":
      case "Unsupported":
        return Option.none();
    }
  };

  /** The decision a flow leads into: a gateway that names, in `jive:ends`, the step whose end states it branches on. */
  const decisionAfter = (flow: DiagramFlow) =>
    Option.flatMap(nodeAt(flow.targetId), (node) =>
      node._tag === "ExclusiveGateway" ? Option.map(node.ends, (decidedStep) => ({ node, decidedStep })) : Option.none(),
    );

  /**
   * Whether a flow is the line out of a step's end state: a flow out of a step's decision, or the one flow out of a step
   * with one end state. A flow out of a step the validator couldn't resolve counts as one, since that step is reported.
   */
  const leavesAStepEndState = (flow: DiagramFlow): boolean => {
    const maybeSource = nodeAt(flow.sourceId);
    if (Option.isNone(maybeSource)) return false;
    const source = maybeSource.value;
    if (source._tag === "ExclusiveGateway") return Option.isSome(source.ends);
    if (source._tag !== "Activity" || Option.isSome(decisionAfter(flow))) return false;
    return Option.match(stepAt(source.id), {
      onNone: () => true,
      onSome: ({ step }) => step.endStates.length === 1,
    });
  };

  for (const flow of diagram.flows) {
    for (const { verb, id } of [
      { verb: "starts at", id: flow.sourceId },
      { verb: "leads to", id: flow.targetId },
    ]) {
      if (Option.isNone(nodeAt(id)))
        report(flow, `this flow ${verb} "${id}", which isn't an event, step or gateway of the workflow's process, so no task can travel it`);
    }
    if (Option.isSome(flow.guard) && (!flow.guard.value.trim() || !leavesAStepEndState(flow))) {
      report(flow, "jive:guard must label a flow out of a step's end state with a nonempty condition");
    }
    if (Option.isNone(flow.limit) && Option.isNone(flow.giveUp)) continue;
    if (Option.isNone(flow.limit) || Option.isNone(flow.giveUp)) {
      report(
        flow,
        "jive:limit caps how many times a flow travels this line and jive:giveUp names the end state it leaves through after that, so a flow has both or neither",
      );
      continue;
    }
    if (!leavesAStepEndState(flow)) {
      report(
        flow,
        "jive:limit caps a line out of a step's end state, so only a flow out of a step's decision (jive:ends) or out of a step with one end state has it",
      );
    }
  }

  /**
   * The limit on the flow out of `endState` of `step`, checked against the step's other end states and the flows out of
   * them, `flowsOfStep`. None when the flow has no limit, or a problem with it is reported.
   */
  const limitOf = (input: {
    readonly step: WorkflowStep;
    readonly endState: string;
    readonly flow: DiagramFlow;
    readonly flowsOfStep: ReadonlyMap<string, DiagramFlow>;
  }): Option.Option<LineLimit> => {
    const { step, endState, flow } = input;
    if (Option.isNone(flow.limit) || Option.isNone(flow.giveUp)) return Option.none();
    const timesText = flow.limit.value;
    const giveUp = flow.giveUp.value;
    const problems: Array<string> = [];
    if (!/^[0-9]+$/.test(timesText) || Number(timesText) < 1) {
      problems.push(`jive:limit="${timesText}" isn't a number of travels: it is a whole number, at least 1`);
    }
    if (giveUp === endState) {
      problems.push(
        `jive:giveUp names "${giveUp}", the end state this flow leaves on; a flow past its limit leaves through another of step ${step.exportName}'s end states`,
      );
    } else if (step.kind === "workflow" && step.resumedEndStates.includes(giveUp)) {
      problems.push(
        `jive:giveUp names "${giveUp}", which isn't an end of step ${step.exportName}: one of its workflow's change events resumes it, so no line leaves it`,
      );
    } else if (!step.endStates.includes(giveUp)) {
      problems.push(`jive:giveUp names "${giveUp}", which isn't an end state of step ${step.exportName}; it declares ${list(step.endStates)}`);
    } else {
      const maybeGiveUpFlow = Option.fromUndefinedOr(input.flowsOfStep.get(giveUp));
      if (Option.isSome(maybeGiveUpFlow) && Option.isSome(maybeGiveUpFlow.value.limit)) {
        problems.push(
          `jive:giveUp names "${giveUp}", whose own flow ${maybeGiveUpFlow.value.id} has a jive:limit too; a flow past its limit gives up through an end state whose flow has none`,
        );
      }
    }
    for (const problem of problems) report(flow, problem);
    return problems.length > 0 ? Option.none() : Option.some({ times: Number(timesText), giveUp });
  };

  const lines: Array<WorkflowLine> = [];
  /** Adds the line a flow draws, and says whether it did: what keeps a flow from leading to a step or end state is reported on its own. */
  const connect = (input: { readonly from: WorkflowLine["from"]; readonly flow: DiagramFlow; readonly limit: Option.Option<LineLimit> }): boolean => {
    const maybeLine = Option.map(Option.all({ to: targetOf(input.flow), target: nodeAt(input.flow.targetId) }), ({ to, target }) => ({
      from: input.from,
      to,
      limit: input.limit,
      line: target.line,
    }));
    lines.push(...Option.toArray(maybeLine));
    return Option.isSome(maybeLine);
  };
  /** Adds the line out of a step's end state, whose flow may label that end state with its guard. */
  const connectStep = (input: {
    readonly resolved: ResolvedStep;
    readonly endState: string;
    readonly flow: DiagramFlow;
    readonly limit: Option.Option<LineLimit>;
  }): void => {
    const {
      resolved: { step, diagramLabels },
      endState,
      flow,
    } = input;
    const connected = connect({ from: { _tag: "StepEnd", step: step.exportName, endState }, flow, limit: input.limit });
    if (!connected || Option.isNone(flow.guard)) return;
    if (step.kind !== "workflow" && step.outcomeLabels.has(endState)) {
      report(flow, `${workflowName} › ${step.exportName}: outcome "${endState}" already has a label in code, remove jive:guard`);
      return;
    }
    diagramLabels.set(endState, flow.guard.value);
  };

  for (const { event, node } of events) {
    const flows = outgoing(node.id);
    const maybeFlow = only(flows);
    if (Option.isNone(maybeFlow)) {
      report(node, `a start event has one flow out; this one has ${flows.length}`);
      continue;
    }
    connect({ from: { _tag: "Event", event: event.id }, flow: maybeFlow.value, limit: Option.none() });
  }

  for (const resolved of stepsByNode.values()) {
    const { step, node } = resolved;
    const flows = outgoing(node.id);
    const maybeFlow = only(flows);
    if (Option.isNone(maybeFlow)) {
      report(
        node,
        flows.length === 0
          ? `end states ${list(step.endStates)} of step ${step.exportName} have nowhere to go: no flow leaves the step`
          : `a step has one flow out; to branch on its end states, lead it into an exclusive gateway with jive:ends="${step.exportName}"`,
      );
      continue;
    }
    const flow = maybeFlow.value;
    const maybeDecision = decisionAfter(flow);
    if (Option.isSome(maybeDecision)) {
      const { node: decision, decidedStep } = maybeDecision.value;
      // The check of every decision's one flow in, below, reports a decision this step doesn't own.
      if (decidedStep !== step.exportName) continue;
      const covered = new Map<string, DiagramFlow>();
      for (const branch of outgoing(decision.id)) {
        if (Option.isNone(branch.name)) {
          report(branch, `a flow out of the decision on ${step.exportName} is named by one of its end states: ${list(step.endStates)}`);
          continue;
        }
        const endState = branch.name.value;
        if (step.kind === "workflow" && step.resumedEndStates.includes(endState)) {
          report(
            branch,
            `"${endState}" isn't an end of step ${step.exportName}: one of its workflow's change events resumes it, so the step waits there and no line leaves it`,
          );
          continue;
        }
        if (!step.endStates.includes(endState)) {
          report(branch, `step ${step.exportName} has no end state "${endState}"; it declares ${list(step.endStates)}`);
          continue;
        }
        const maybeCoveredBy = Option.fromUndefinedOr(covered.get(endState));
        if (Option.isSome(maybeCoveredBy)) {
          report(branch, `end state "${endState}" of step ${step.exportName} already leaves through flow ${maybeCoveredBy.value.id}`);
          continue;
        }
        covered.set(endState, branch);
      }
      for (const [endState, branch] of covered) {
        const maybeLimit = limitOf({ step, endState, flow: branch, flowsOfStep: covered });
        connectStep({ resolved, endState, flow: branch, limit: maybeLimit });
      }
      for (const endState of step.endStates) {
        if (!covered.has(endState)) {
          report(decision, `end state "${endState}" of step ${step.exportName} has nowhere to go: no flow out of this decision is named "${endState}"`);
        }
      }
      continue;
    }
    const maybeEndState = only(step.endStates);
    if (Option.isNone(maybeEndState)) {
      report(
        node,
        `end states ${list(step.endStates)} of step ${step.exportName} have nowhere to go: a step with more than one end state leads into an exclusive gateway with jive:ends="${step.exportName}", with a flow named by each`,
      );
      continue;
    }
    const endState = maybeEndState.value;
    connectStep({ resolved, endState, flow, limit: limitOf({ step, endState, flow, flowsOfStep: new Map([[endState, flow]]) }) });
  }

  for (const node of diagram.nodes) {
    if (node._tag !== "ExclusiveGateway" || Option.isNone(node.ends)) continue;
    const decidedStep = node.ends.value;
    const namesAStep = diagram.nodes.some((other) => other._tag === "Activity" && Option.contains(other.exportName, decidedStep));
    if (!namesAStep) {
      report(node, `jive:ends="${decidedStep}" names no step of this workflow`);
      continue;
    }
    if (!stepsByExport.has(decidedStep)) continue;
    const maybeStepBefore = Option.flatMap(only(incoming(node.id)), (flow) => stepAt(flow.sourceId));
    if (!Option.exists(maybeStepBefore, ({ step }) => step.exportName === decidedStep)) {
      report(node, `the decision on ${decidedStep} comes right after it: its one flow in comes from that step`);
    }
  }

  if (Option.isSome(diagram.process) && diagram.nodes.every((node) => node._tag !== "StartEvent")) {
    report(diagram.process.value, "the workflow has no start event, so nothing ever runs it");
  }
  if (diagnostics.length > 0 || Option.isNone(maybeResolved)) return Result.fail(diagnostics);
  for (const { step, node } of stepsByExport.values()) {
    if (!lines.some((line) => line.to._tag === "Step" && line.to.step === step.exportName)) {
      report(node, `step ${step.exportName} is never reached: no event or end state leads to it`);
    }
  }
  if (diagnostics.length > 0) return Result.fail(diagnostics);
  const { process, exportName, modulePath, settings } = maybeResolved.value;
  return Result.succeed({
    source: diagram.file,
    title: process.name,
    workflow: { exportName, modulePath },
    endStates: settings.endStates,
    events: events.map(({ event }) => event),
    steps: [...stepsByExport.values()].map(({ step }) => step),
    lines,
    description: process.documentation,
  });
};

const resolveWorkflow = (input: {
  readonly diagram: WorkflowDiagram;
  readonly definitions: PackageDefinitions;
  readonly report: (at: { readonly id: string; readonly line: number }, message: string) => void;
}): Option.Option<ResolvedWorkflow> => {
  const { diagram, definitions, report } = input;
  if (Option.isNone(diagram.process)) return Option.none();
  const process = diagram.process.value;
  if (Option.isNone(process.exportName) || Option.isNone(process.modulePath)) {
    report(process, "the process names its workflow's settings with jive:export and the module exporting them with jive:module");
    return Option.none();
  }
  const exportName = process.exportName.value;
  const modulePath = process.modulePath.value;
  const maybeModule = Option.fromUndefinedOr(definitions.workflowModules.get(modulePath));
  if (Option.isNone(maybeModule)) {
    report(process, `the module "${modulePath}" can't be loaded`);
    return Option.none();
  }
  const module = maybeModule.value;
  if (module._tag === "NotLoadable") {
    report(process, `the module "${modulePath}" can't be loaded: ${module.reason}`);
    return Option.none();
  }
  const maybeExported = Option.fromUndefinedOr(module.exports.get(exportName));
  if (Option.isNone(maybeExported)) {
    report(process, `"${modulePath}" exports nothing named ${exportName}`);
    return Option.none();
  }
  const exported = maybeExported.value;
  if (exported._tag !== "WorkflowSettings") {
    const reason = exported._tag === "NotADefinition" ? exported.reason : "expected { task, endStates, budgets }";
    report(process, `the export ${exportName} of "${modulePath}" isn't a workflow's settings: ${reason}`);
    return Option.none();
  }
  return Option.some({ process, exportName, modulePath, settings: exported });
};
