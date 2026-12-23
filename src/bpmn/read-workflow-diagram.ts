// A consumer's compile includes only the files it imports, so this file pulls in the declaration it needs.
/// <reference path="./bpmn-moddle.d.ts" />
import { BpmnModdle } from "bpmn-moddle";
import { Effect, Option, Result, Schema } from "effect";
import type { Diagnostic } from "../diagnostic";
import { jiveModdleExtension } from "./jive-extension";
import type { DiagramFlow, DiagramNode, StartEventDefinition, WorkflowDiagram } from "./workflow-diagram";

export interface ReadDiagram {
  readonly diagram: WorkflowDiagram;
  readonly diagnostics: ReadonlyArray<Diagnostic>;
}

const OptionalString = Schema.optionalKey(Schema.String);

/** What this package reads of a moddle element; moddle keeps typed attributes, `jive:` ones included, as properties. */
const ModdleElement = Schema.Struct({
  $type: Schema.String,
  id: Schema.String,
  name: OptionalString,
  kind: OptionalString,
  export: OptionalString,
  module: OptionalString,
  schema: OptionalString,
  field: OptionalString,
  resumes: OptionalString,
  key: OptionalString,
  leftAs: OptionalString,
  turn: OptionalString,
  resource: OptionalString,
  eventTypes: OptionalString,
  guard: OptionalString,
  documentation: Schema.optionalKey(Schema.Array(Schema.Struct({ text: OptionalString }))),
  each: OptionalString,
  returns: OptionalString,
  collect: OptionalString,
  collectWhen: OptionalString,
  ends: OptionalString,
  end: OptionalString,
  limit: OptionalString,
  giveUp: OptionalString,
  sourceRef: Schema.optionalKey(Schema.Struct({ id: Schema.String })),
  targetRef: Schema.optionalKey(Schema.Struct({ id: Schema.String })),
  eventDefinitions: Schema.optionalKey(
    Schema.Array(Schema.Struct({ $type: Schema.String, timeCycle: Schema.optionalKey(Schema.Struct({ body: OptionalString })) })),
  ),
  loopCharacteristics: Schema.optionalKey(Schema.Struct({ $type: Schema.String, isSequential: Schema.optionalKey(Schema.Boolean) })),
});
type ModdleElement = typeof ModdleElement.Type;

/** Root and flow elements stay undecoded here, so each is decoded whole as a `ModdleElement`, never a stripped copy. */
const ModdleDefinitions = Schema.Struct({ rootElements: Schema.optionalKey(Schema.Array(Schema.Unknown)) });
const ModdleProcessContents = Schema.Struct({ flowElements: Schema.optionalKey(Schema.Array(Schema.Unknown)) });
const decodeProcessContents = Schema.decodeUnknownResult(ModdleProcessContents);

const ModdleWarning = Schema.Struct({ message: Schema.String, element: Schema.optionalKey(Schema.Struct({ id: OptionalString })) });

const decodeElement = Schema.decodeUnknownResult(ModdleElement);
const decodeDefinitions = Schema.decodeUnknownResult(ModdleDefinitions);
const decodeWarning = Schema.decodeUnknownResult(ModdleWarning);

const ACTIVITY_TYPES = new Set([
  "bpmn:Task",
  "bpmn:ServiceTask",
  "bpmn:CallActivity",
  "bpmn:UserTask",
  "bpmn:ScriptTask",
  "bpmn:SendTask",
  "bpmn:ReceiveTask",
  "bpmn:ManualTask",
  "bpmn:BusinessRuleTask",
]);

const START_EVENT_DEFINITIONS: Readonly<Record<string, StartEventDefinition>> = {
  "bpmn:MessageEventDefinition": "message",
  "bpmn:ConditionalEventDefinition": "conditional",
  "bpmn:TimerEventDefinition": "timer",
  "bpmn:SignalEventDefinition": "signal",
};

/** The line an element is written on, found by its `id` attribute; moddle keeps no positions. */
const lineOfId = (input: { readonly source: string; readonly id: string }): number => {
  const index = input.source.search(new RegExp(`\\sid="${input.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
  return index < 0 ? 1 : input.source.slice(0, index).split("\n").length;
};

const documentationOf = (element: ModdleElement) => {
  const text = (element.documentation ?? [])
    .map((each) => (each.text ?? "").split("\n").map((line) => line.trim()).join("\n").trim())
    .filter((part) => part !== "")
    .join("\n\n");
  return text === "" ? Option.none() : Option.some(text);
};

const nodeOf = (element: ModdleElement, located: { readonly id: string; readonly line: number; readonly name: Option.Option<string> }): Option.Option<DiagramNode> => {
  const optional = Option.fromUndefinedOr;
  switch (element.$type) {
    case "bpmn:StartEvent": {
      const definitions = element.eventDefinitions ?? [];
      const first = definitions[0];
      const definition: StartEventDefinition =
        first === undefined ? "none" : definitions.length > 1 ? "other" : (START_EVENT_DEFINITIONS[first.$type] ?? "other");
      return Option.some({
        ...located,
        _tag: "StartEvent",
        resource: optional(element.resource),
        eventTypes: optional(element.eventTypes),
        definition,
        timeCycle: optional(first?.timeCycle?.body),
        kind: optional(element.kind),
        schema: optional(element.schema),
        field: optional(element.field),
        resumes: optional(element.resumes),
        key: optional(element.key),
        leftAs: optional(element.leftAs),
        turn: optional(element.turn),
      });
    }
    case "bpmn:ExclusiveGateway":
      return Option.some({ ...located, _tag: "ExclusiveGateway", ends: optional(element.ends) });
    case "bpmn:EndEvent":
      return Option.some({ ...located, _tag: "EndEvent", end: optional(element.end) });
    case "bpmn:SequenceFlow":
      return Option.none();
    default: {
      if (!ACTIVITY_TYPES.has(element.$type)) return Option.some({ ...located, _tag: "Unsupported", bpmnType: element.$type });
      const loop = element.loopCharacteristics;
      const multiInstance =
        loop === undefined || loop.$type !== "bpmn:MultiInstanceLoopCharacteristics" ? "none" : loop.isSequential === true ? "sequential" : "parallel";
      return Option.some({
        ...located,
        _tag: "Activity",
        documentation: documentationOf(element),
        bpmnType: element.$type,
        multiInstance,
        kind: optional(element.kind),
        exportName: optional(element.export),
        each: optional(element.each),
        returns: optional(element.returns),
        collect: optional(element.collect),
        collectWhen: optional(element.collectWhen),
      });
    }
  }
};

/**
 * Reads a BPMN 2.0 XML workflow diagram with bpmn-moddle, the `jive` extension registered. Problems in the XML itself
 * (unparsable content, an unknown `jive:` attribute, more than one process) are diagnostics; what the elements mean
 * is the validator's to check.
 */
export const readWorkflowDiagram = Effect.fn("readWorkflowDiagram")(function* (input: { readonly file: string; readonly source: string }) {
  const diagnostics: Array<Diagnostic> = [];
  const report = (diagnostic: { readonly line: number; readonly element: string; readonly message: string }) =>
    diagnostics.push({ file: input.file, ...diagnostic });
  const empty: WorkflowDiagram = { file: input.file, process: Option.none(), nodes: [], flows: [] };

  const parsed = yield* Effect.result(
    Effect.tryPromise({
      try: () => new BpmnModdle({ jive: jiveModdleExtension }).fromXML(input.source),
      catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
    }),
  );
  if (Result.isFailure(parsed)) {
    const line = /line: (\d+)/.exec(parsed.failure)?.[1];
    report({ line: line === undefined ? 1 : Math.max(1, Number(line) + 1), element: "bpmn:definitions", message: `the file isn't BPMN 2.0 XML: ${parsed.failure.split("\n")[0] ?? ""}` });
    const failed: ReadDiagram = { diagram: empty, diagnostics };
    return failed;
  }

  for (const rawWarning of parsed.success.warnings) {
    const warning = decodeWarning(rawWarning);
    if (Result.isFailure(warning)) continue;
    const elementId = warning.success.element?.id;
    const atLine = /line: (\d+)/.exec(warning.success.message)?.[1];
    report({
      line: elementId !== undefined ? lineOfId({ source: input.source, id: elementId }) : atLine === undefined ? 1 : Number(atLine) + 1,
      element: elementId ?? "bpmn:definitions",
      message: warning.success.message.split("\n")[0] ?? warning.success.message,
    });
  }

  const definitions = decodeDefinitions(parsed.success.rootElement);
  const rootElements = Result.isSuccess(definitions) ? (definitions.success.rootElements ?? []) : [];
  const decodedProcesses = rootElements.flatMap((rootElement) => {
    const decoded = decodeElement(rootElement);
    const contents = decodeProcessContents(rootElement);
    if (Result.isFailure(decoded) || decoded.success.$type !== "bpmn:Process") return [];
    return [{ element: decoded.success, flowElements: Result.isSuccess(contents) ? (contents.success.flowElements ?? []) : [] }];
  });
  const [first, ...others] = decodedProcesses;
  for (const other of others) {
    report({ line: lineOfId({ source: input.source, id: other.element.id }), element: other.element.id, message: "a workflow diagram holds one bpmn:process; this is a second one" });
  }
  if (first === undefined) {
    report({ line: 1, element: "bpmn:definitions", message: "the diagram has no bpmn:process, so it defines no workflow" });
    const noProcess: ReadDiagram = { diagram: empty, diagnostics };
    return noProcess;
  }

  const locate = (element: ModdleElement) => ({
    id: element.id,
    line: lineOfId({ source: input.source, id: element.id }),
    name: Option.fromUndefinedOr(element.name),
  });
  const nodes: Array<DiagramNode> = [];
  const flows: Array<DiagramFlow> = [];
  for (const rawElement of first.flowElements) {
    const decoded = decodeElement(rawElement);
    if (Result.isFailure(decoded)) continue;
    const element = decoded.success;
    if (element.$type === "bpmn:SequenceFlow") {
      if (element.sourceRef !== undefined && element.targetRef !== undefined) {
        flows.push({
          ...locate(element),
          sourceId: element.sourceRef.id,
          guard: Option.fromUndefinedOr(element.guard),
          targetId: element.targetRef.id,
          limit: Option.fromUndefinedOr(element.limit),
          giveUp: Option.fromUndefinedOr(element.giveUp),
        });
      } else {
        report({ line: locate(element).line, element: element.id, message: "this sequence flow has no sourceRef or targetRef" });
      }
      continue;
    }
    const maybeNode = nodeOf(element, locate(element));
    if (Option.isSome(maybeNode)) nodes.push(maybeNode.value);
  }

  const process = first.element;
  const diagram: WorkflowDiagram = {
    file: input.file,
    process: Option.some({
      ...locate(process),
      exportName: Option.fromUndefinedOr(process.export),
      modulePath: Option.fromUndefinedOr(process.module),
      documentation: documentationOf(process),
    }),
    nodes,
    flows,
  };
  const result: ReadDiagram = { diagram, diagnostics };
  return result;
});
