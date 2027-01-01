import { Array as Arr, Effect, Option, pipe, Record, Result, Schema, SchemaIssue, String as Str } from "effect";
import { absentAsEmptyList } from "../absent-as-empty-list";
import type { Diagnostic } from "../diagnostic";
import { jiveModdleExtension } from "./jive-extension";
import { BpmnModdle } from "./moddle";
import type { DiagramFlow, DiagramNode, StartEventDefinition, WorkflowDiagram } from "./workflow-diagram";

export interface ReadDiagram {
  readonly diagram: WorkflowDiagram;
  readonly diagnostics: ReadonlyArray<Diagnostic>;
}

const OptionalString = Schema.OptionFromOptionalKey(Schema.String);

const EventDefinition = Schema.Struct({
  $type: Schema.String,
  timeCycle: Schema.OptionFromOptionalKey(Schema.Struct({ body: OptionalString })),
});

/** What this package reads of a moddle element; moddle keeps typed attributes, `jive:` ones included, as properties, and leaves out empty lists. */
const ModdleElement = Schema.Struct({
  $type: Schema.String,
  id: OptionalString,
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
  documentation: absentAsEmptyList(Schema.Struct({ text: OptionalString })),
  each: OptionalString,
  returns: OptionalString,
  collect: OptionalString,
  collectWhen: OptionalString,
  ends: OptionalString,
  end: OptionalString,
  limit: OptionalString,
  giveUp: OptionalString,
  sourceRef: Schema.OptionFromOptionalKey(Schema.Struct({ id: Schema.String })),
  targetRef: Schema.OptionFromOptionalKey(Schema.Struct({ id: Schema.String })),
  eventDefinitions: absentAsEmptyList(EventDefinition),
  loopCharacteristics: Schema.OptionFromOptionalKey(
    Schema.Struct({ $type: Schema.String, isSequential: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))) }),
  ),
});
type ModdleElement = typeof ModdleElement.Type;

const PROCESS_TYPE = "bpmn:Process";
const ModdleProcess = Schema.Struct({ ...ModdleElement.fields, $type: Schema.Literal(PROCESS_TYPE), flowElements: absentAsEmptyList(ModdleElement) });
/** A root element this package doesn't read, such as a `bpmn:message`. */
const OtherRootElement = Schema.Struct({ $type: Schema.String.check(Schema.makeFilter((type) => type !== PROCESS_TYPE)) });

/** What bpmn-moddle makes of a file. */
const ModdleFile = Schema.Struct({
  rootElement: Schema.Struct({ rootElements: absentAsEmptyList(Schema.Union([ModdleProcess, OtherRootElement])) }),
  warnings: Schema.Array(Schema.Struct({ message: Schema.String, element: Schema.OptionFromOptionalKey(Schema.Struct({ id: OptionalString })) })),
});

const decodeFile = Schema.decodeUnknownEffect(ModdleFile);
const formatIssue = SchemaIssue.makeFormatterDefault();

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

/** The element and line a problem with the whole file, or with something the file gives no position for, is reported at. */
const WHOLE_FILE = { line: 1, element: "bpmn:definitions" } as const;

/** The line an element is written on, found by its `id` attribute; moddle keeps no positions. */
const lineOfId = (input: { readonly source: string; readonly id: string }): number =>
  Option.match(Option.fromNullOr(new RegExp(`\\sid="${input.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).exec(input.source)), {
    onNone: () => WHOLE_FILE.line,
    onSome: ({ index }) => input.source.slice(0, index).split("\n").length,
  });

/** The line moddle's message names, which it counts from 0. */
const lineInMessage = (message: string): Option.Option<number> => Option.map(Str.match(/(?<=line: )\d+/)(message), ([line]) => Number(line) + 1);

/** The id a second element has, which moddle reports only as unparsable content, naming the id on a later line of its message. */
const duplicateIdInMessage = (message: string): Option.Option<string> =>
  Option.map(Str.match(/(?<=nested error: duplicate ID <)[^>]+(?=>)/)(message), ([id]) => id);

const firstLine = (text: string): string => Arr.headNonEmpty(Str.split(text, "\n"));

const documentationOf = (element: ModdleElement): Option.Option<string> =>
  pipe(
    Arr.getSomes(element.documentation.map((each) => each.text)),
    Arr.map((text) =>
      text
        .split("\n")
        .map((line) => line.trim())
        .join("\n")
        .trim(),
    ),
    Arr.filter(Str.isNonEmpty),
    Arr.join("\n\n"),
    Option.liftPredicate(Str.isNonEmpty),
  );

const startEventDefinitionOf = (definitions: ModdleElement["eventDefinitions"]): StartEventDefinition => {
  if (definitions.length > 1) return "other";
  return Option.match(Arr.head(definitions), {
    onNone: () => "none",
    onSome: ({ $type }) => Option.getOrElse(Record.get(START_EVENT_DEFINITIONS, $type), () => "other"),
  });
};

const multiInstanceOf = (element: ModdleElement): Extract<DiagramNode, { _tag: "Activity" }>["multiInstance"] =>
  Option.match(
    Option.filter(element.loopCharacteristics, ({ $type }) => $type === "bpmn:MultiInstanceLoopCharacteristics"),
    {
      onNone: () => "none",
      onSome: ({ isSequential }) => (isSequential ? "sequential" : "parallel"),
    },
  );

type Located = Pick<DiagramNode, "id" | "line" | "name">;

/** The node a flow element other than a sequence flow is. */
const nodeOf = (element: ModdleElement, located: Located): DiagramNode => {
  switch (element.$type) {
    case "bpmn:StartEvent":
      return {
        ...located,
        _tag: "StartEvent",
        resource: element.resource,
        eventTypes: element.eventTypes,
        definition: startEventDefinitionOf(element.eventDefinitions),
        timeCycle: pipe(
          Arr.head(element.eventDefinitions),
          Option.flatMap((definition) => definition.timeCycle),
          Option.flatMap((timeCycle) => timeCycle.body),
        ),
        kind: element.kind,
        schema: element.schema,
        field: element.field,
        resumes: element.resumes,
        key: element.key,
        leftAs: element.leftAs,
        turn: element.turn,
      };
    case "bpmn:ExclusiveGateway":
      return { ...located, _tag: "ExclusiveGateway", ends: element.ends };
    case "bpmn:EndEvent":
      return { ...located, _tag: "EndEvent", end: element.end };
    default:
      if (!ACTIVITY_TYPES.has(element.$type)) return { ...located, _tag: "Unsupported", bpmnType: element.$type };
      return {
        ...located,
        _tag: "Activity",
        documentation: documentationOf(element),
        bpmnType: element.$type,
        multiInstance: multiInstanceOf(element),
        kind: element.kind,
        exportName: element.export,
        each: element.each,
        returns: element.returns,
        collect: element.collect,
        collectWhen: element.collectWhen,
      };
  }
};

/**
 * Reads a BPMN 2.0 XML workflow diagram with bpmn-moddle, the `jive` extension registered. Problems in the XML itself
 * (unparsable content, an unknown `jive:` attribute, an element without an id, more than one process) are diagnostics;
 * what the elements mean is the validator's to check.
 */
export const readWorkflowDiagram = Effect.fn("readWorkflowDiagram")(function* (input: { readonly file: string; readonly source: string }) {
  const diagnostics: Array<Diagnostic> = [];
  const report = (diagnostic: Omit<Diagnostic, "file">) => diagnostics.push({ file: input.file, ...diagnostic });
  const empty: WorkflowDiagram = { file: input.file, process: Option.none(), nodes: [], flows: [] };

  /** Reports a message of moddle's, at the line it names, and at the element it names when that is a second element with one id. */
  const reportMessage = (message: string) => {
    const line = Option.getOrElse(lineInMessage(message), () => WHOLE_FILE.line);
    return Option.match(duplicateIdInMessage(message), {
      onNone: () => report({ ...WHOLE_FILE, line, message: firstLine(message) }),
      onSome: (id) => report({ line, element: id, message: `another element already has the id ${id}; each element's id is its own` }),
    });
  };

  const parsed = yield* pipe(
    Effect.tryPromise({
      try: () => new BpmnModdle({ jive: jiveModdleExtension }).fromXML(input.source),
      catch: (cause) => `the file isn't BPMN 2.0 XML: ${cause instanceof Error ? cause.message : String(cause)}`,
    }),
    Effect.flatMap((file) =>
      Effect.mapError(
        decodeFile(file),
        ({ issue }) => `bpmn-moddle read the file into a form this compiler doesn't know: ${formatIssue(issue).replaceAll("\n", "")}`,
      ),
    ),
    Effect.result,
  );
  if (Result.isFailure(parsed)) {
    reportMessage(parsed.failure);
    const failed: ReadDiagram = { diagram: empty, diagnostics };
    return failed;
  }

  for (const warning of parsed.success.warnings) {
    Option.match(
      Option.flatMap(warning.element, (element) => element.id),
      {
        onNone: () => reportMessage(warning.message),
        onSome: (id) => report({ line: lineOfId({ source: input.source, id }), element: id, message: firstLine(warning.message) }),
      },
    );
  }

  /** Where the element is written. One without an id can't be in the diagram, whose flows and problems name elements by id, so it is reported. */
  const locate = (element: ModdleElement): Option.Option<Located> =>
    Option.match(element.id, {
      onNone: () => {
        const named = Option.match(element.name, { onNone: () => "without a name", onSome: (name) => `named "${name}"` });
        report({ ...WHOLE_FILE, element: element.$type, message: `a ${element.$type} ${named} has no id, by which flows and problems name each element` });
        return Option.none();
      },
      onSome: (id) => Option.some({ id, line: lineOfId({ source: input.source, id }), name: element.name }),
    });

  const processes = parsed.success.rootElement.rootElements.flatMap((element) => ("flowElements" in element ? [element] : []));
  if (!Arr.isReadonlyArrayNonEmpty(processes)) {
    report({ ...WHOLE_FILE, message: "the diagram has no bpmn:process, so it defines no workflow" });
    const noProcess: ReadDiagram = { diagram: empty, diagnostics };
    return noProcess;
  }
  const [process, ...others] = processes;
  const maybeProcessLocated = locate(process);
  for (const { id, line } of Arr.getSomes(others.map(locate))) {
    report({ line, element: id, message: "a workflow diagram holds one bpmn:process; this is a second one" });
  }

  const nodes: Array<DiagramNode> = [];
  const flows: Array<DiagramFlow> = [];
  for (const element of process.flowElements) {
    const maybeLocated = locate(element);
    if (Option.isNone(maybeLocated)) continue;
    const located = maybeLocated.value;
    if (element.$type !== "bpmn:SequenceFlow") {
      nodes.push(nodeOf(element, located));
      continue;
    }
    const maybeEnds = Option.all({ source: element.sourceRef, target: element.targetRef });
    if (Option.isNone(maybeEnds)) {
      report({ line: located.line, element: located.id, message: "this sequence flow has no sourceRef or targetRef" });
      continue;
    }
    const { source, target } = maybeEnds.value;
    flows.push({ ...located, sourceId: source.id, targetId: target.id, guard: element.guard, limit: element.limit, giveUp: element.giveUp });
  }

  const diagram: WorkflowDiagram = {
    file: input.file,
    process: Option.map(maybeProcessLocated, (located) => ({
      ...located,
      exportName: process.export,
      modulePath: process.module,
      documentation: documentationOf(process),
    })),
    nodes,
    flows,
  };
  const result: ReadDiagram = { diagram, diagnostics };
  return result;
});
