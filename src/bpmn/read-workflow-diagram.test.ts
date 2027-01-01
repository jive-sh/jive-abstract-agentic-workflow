import { describe, expect, spyOn, test } from "bun:test";
import { Effect, Option } from "effect";
import { formatDiagnostic } from "../diagnostic";
import { BpmnModdle } from "./moddle";
import { readWorkflowDiagram } from "./read-workflow-diagram";

/** A diagram file holding `contents`, which starts on line 4. */
const diagramOf = (contents: string) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xmlns:jive="https://jive.sh/schema/workflow/1" id="definitions" targetNamespace="https://jive.sh/workflows">
${contents}
</bpmn:definitions>`;
const processOf = (elements: string) => diagramOf(`<bpmn:process id="p">\n${elements}\n</bpmn:process>`);

const read = (source: string) => Effect.runPromise(readWorkflowDiagram({ file: "d.bpmn", source }));
const problemsOf = async (source: string) => (await read(source)).diagnostics.map(formatDiagnostic);

describe("readWorkflowDiagram", () => {
  test("reads every attribute of each element, and says none for each one the file leaves out", async () => {
    const maybeNone = Option.none();
    const { diagram, diagnostics } = await read(
      diagramOf(`<bpmn:process id="p" name="P" jive:export="settings" jive:module="./src/p.ts">
<bpmn:documentation>First
   line.</bpmn:documentation>
<bpmn:documentation></bpmn:documentation>
<bpmn:documentation>Second.</bpmn:documentation>
<bpmn:startEvent id="full" name="Full" jive:kind="k" jive:schema="s" jive:field="f" jive:resumes="r" jive:key="key" jive:leftAs="l" jive:turn="t" jive:resource="res" jive:eventTypes="a b">
<bpmn:timerEventDefinition><bpmn:timeCycle xsi:type="bpmn:tFormalExpression">R/P1D</bpmn:timeCycle></bpmn:timerEventDefinition>
</bpmn:startEvent>
<bpmn:startEvent id="bare" />
<bpmn:startEvent id="two"><bpmn:timerEventDefinition /><bpmn:signalEventDefinition /></bpmn:startEvent>
<bpmn:startEvent id="escalation"><bpmn:escalationEventDefinition /></bpmn:startEvent>
<bpmn:startEvent id="message"><bpmn:messageEventDefinition /></bpmn:startEvent>
<bpmn:startEvent id="conditional"><bpmn:conditionalEventDefinition /></bpmn:startEvent>
<bpmn:startEvent id="signal"><bpmn:signalEventDefinition /></bpmn:startEvent>
<bpmn:callActivity id="call" name="Call" jive:kind="workflow" jive:export="e" jive:each="items" jive:returns="a" jive:collect="c" jive:collectWhen="w">
<bpmn:documentation>Waits.</bpmn:documentation>
<bpmn:multiInstanceLoopCharacteristics />
</bpmn:callActivity>
<bpmn:serviceTask id="bareTask" />
<bpmn:task id="inTurn"><bpmn:multiInstanceLoopCharacteristics isSequential="true" /></bpmn:task>
<bpmn:task id="loops"><bpmn:standardLoopCharacteristics /></bpmn:task>
<bpmn:exclusiveGateway id="decision" jive:ends="e" />
<bpmn:exclusiveGateway id="join" />
<bpmn:endEvent id="end" jive:end="done" />
<bpmn:endEvent id="bareEnd" />
<bpmn:parallelGateway id="fork" />
<bpmn:sequenceFlow id="flow" name="F" sourceRef="bare" targetRef="bareTask" jive:guard="g" jive:limit="2" jive:giveUp="u" />
<bpmn:sequenceFlow id="bareFlow" sourceRef="bareTask" targetRef="end" />
</bpmn:process>`),
    );
    expect(diagnostics).toEqual([]);
    expect(diagram.process).toEqual(
      Option.some({
        id: "p",
        line: 4,
        name: Option.some("P"),
        exportName: Option.some("settings"),
        modulePath: Option.some("./src/p.ts"),
        documentation: Option.some("First\nline.\n\nSecond."),
      }),
    );
    const bareStart = {
      _tag: "StartEvent" as const,
      name: maybeNone,
      timeCycle: maybeNone,
      kind: maybeNone,
      schema: maybeNone,
      field: maybeNone,
      resumes: maybeNone,
      key: maybeNone,
      leftAs: maybeNone,
      turn: maybeNone,
      resource: maybeNone,
      eventTypes: maybeNone,
    };
    const bareActivity = {
      _tag: "Activity" as const,
      name: maybeNone,
      documentation: maybeNone,
      kind: maybeNone,
      exportName: maybeNone,
      each: maybeNone,
      returns: maybeNone,
      collect: maybeNone,
      collectWhen: maybeNone,
      multiInstance: "none" as const,
    };
    expect(diagram.nodes).toEqual([
      {
        _tag: "StartEvent",
        id: "full",
        line: 9,
        name: Option.some("Full"),
        definition: "timer",
        timeCycle: Option.some("R/P1D"),
        kind: Option.some("k"),
        schema: Option.some("s"),
        field: Option.some("f"),
        resumes: Option.some("r"),
        key: Option.some("key"),
        leftAs: Option.some("l"),
        turn: Option.some("t"),
        resource: Option.some("res"),
        eventTypes: Option.some("a b"),
      },
      { ...bareStart, id: "bare", line: 12, definition: "none" },
      { ...bareStart, id: "two", line: 13, definition: "other" },
      { ...bareStart, id: "escalation", line: 14, definition: "other" },
      { ...bareStart, id: "message", line: 15, definition: "message" },
      { ...bareStart, id: "conditional", line: 16, definition: "conditional" },
      { ...bareStart, id: "signal", line: 17, definition: "signal" },
      {
        _tag: "Activity",
        id: "call",
        line: 18,
        name: Option.some("Call"),
        bpmnType: "bpmn:CallActivity",
        multiInstance: "parallel",
        documentation: Option.some("Waits."),
        kind: Option.some("workflow"),
        exportName: Option.some("e"),
        each: Option.some("items"),
        returns: Option.some("a"),
        collect: Option.some("c"),
        collectWhen: Option.some("w"),
      },
      { ...bareActivity, id: "bareTask", line: 22, bpmnType: "bpmn:ServiceTask" },
      { ...bareActivity, id: "inTurn", line: 23, bpmnType: "bpmn:Task", multiInstance: "sequential" },
      { ...bareActivity, id: "loops", line: 24, bpmnType: "bpmn:Task" },
      { _tag: "ExclusiveGateway", id: "decision", line: 25, name: maybeNone, ends: Option.some("e") },
      { _tag: "ExclusiveGateway", id: "join", line: 26, name: maybeNone, ends: maybeNone },
      { _tag: "EndEvent", id: "end", line: 27, name: maybeNone, end: Option.some("done") },
      { _tag: "EndEvent", id: "bareEnd", line: 28, name: maybeNone, end: maybeNone },
      { _tag: "Unsupported", id: "fork", line: 29, name: maybeNone, bpmnType: "bpmn:ParallelGateway" },
    ]);
    expect(diagram.flows).toEqual([
      {
        id: "flow",
        line: 30,
        name: Option.some("F"),
        sourceId: "bare",
        targetId: "bareTask",
        guard: Option.some("g"),
        limit: Option.some("2"),
        giveUp: Option.some("u"),
      },
      { id: "bareFlow", line: 31, name: maybeNone, sourceId: "bareTask", targetId: "end", guard: maybeNone, limit: maybeNone, giveUp: maybeNone },
    ]);
  });

  test.each([
    {
      name: "an unknown jive attribute, at its element",
      source: processOf('<bpmn:task id="t" jive:color="green" />'),
      says: ["d.bpmn:5 (t): unknown attribute <jive:color>"],
    },
    {
      name: "an unknown attribute of an element without an id, at the top of the file",
      source: processOf('<bpmn:task id="t"><bpmn:multiInstanceLoopCharacteristics jive:color="green" /></bpmn:task>'),
      says: ["d.bpmn:1 (bpmn:definitions): unknown attribute <jive:color>"],
    },
    {
      name: "an element the BPMN schema doesn't have, at its line",
      source: processOf('<bpmn:task id="t" />\n<bpmn:tusk id="u" />'),
      says: ["d.bpmn:6 (bpmn:definitions): unparsable content <bpmn:tusk> detected"],
    },
    {
      name: "a second element with the same id",
      source: processOf('<bpmn:task id="t" />\n<bpmn:task id="t" />'),
      says: ["d.bpmn:6 (t): another element already has the id t; each element's id is its own"],
    },
    {
      name: "an encoding the reader doesn't decode",
      source: processOf('<bpmn:task id="t" />').replace("UTF-8", "latin1"),
      says: ["d.bpmn:1 (bpmn:definitions): unsupported document encoding <latin1>, falling back to UTF-8"],
    },
    {
      name: "a flow to an element that isn't there",
      source: processOf('<bpmn:task id="t" />\n<bpmn:sequenceFlow id="f" sourceRef="t" targetRef="gone" />'),
      says: ["d.bpmn:6 (f): unresolved reference <gone>", "d.bpmn:6 (f): this sequence flow has no sourceRef or targetRef"],
    },
    {
      name: "a flow that names no target",
      source: processOf('<bpmn:task id="t" />\n<bpmn:sequenceFlow id="f" sourceRef="t" />'),
      says: ["d.bpmn:6 (f): this sequence flow has no sourceRef or targetRef"],
    },
    {
      name: "each process after the first",
      source: diagramOf('<bpmn:process id="p" />\n<bpmn:process id="q" />\n<bpmn:process id="r" />'),
      says: [
        "d.bpmn:5 (q): a workflow diagram holds one bpmn:process; this is a second one",
        "d.bpmn:6 (r): a workflow diagram holds one bpmn:process; this is a second one",
      ],
    },
    {
      name: "a diagram without a process",
      source: diagramOf('<bpmn:message id="m" />'),
      says: ["d.bpmn:1 (bpmn:definitions): the diagram has no bpmn:process, so it defines no workflow"],
    },
    {
      name: "a diagram with nothing in it",
      source: diagramOf(""),
      says: ["d.bpmn:1 (bpmn:definitions): the diagram has no bpmn:process, so it defines no workflow"],
    },
    {
      name: "XML that isn't BPMN",
      source: "<html />",
      says: ["d.bpmn:1 (bpmn:definitions): the file isn't BPMN 2.0 XML: failed to parse document as <bpmn:Definitions>"],
    },
    { name: "an empty file", source: "", says: ["d.bpmn:1 (bpmn:definitions): the file isn't BPMN 2.0 XML: unparsable content detected"] },
  ])("reports $name", async ({ source, says }) => {
    expect(await problemsOf(source)).toEqual([...says]);
  });

  /** The compiler used to leave each of these out of the workflow, or say there was no process, and compile the rest. */
  test.each([
    {
      name: "a step",
      source: processOf('<bpmn:task id="t" />\n<bpmn:serviceTask name="Forgotten" jive:kind="code" />'),
      says: ['d.bpmn:1 (bpmn:ServiceTask): a bpmn:ServiceTask named "Forgotten" has no id, by which flows and problems name each element'],
    },
    {
      name: "a start event without a name",
      source: processOf('<bpmn:startEvent jive:kind="timer" />'),
      says: ["d.bpmn:1 (bpmn:StartEvent): a bpmn:StartEvent without a name has no id, by which flows and problems name each element"],
    },
    {
      name: "a sequence flow",
      source: processOf('<bpmn:task id="t" />\n<bpmn:sequenceFlow name="again" sourceRef="t" targetRef="t" />'),
      says: ['d.bpmn:1 (bpmn:SequenceFlow): a bpmn:SequenceFlow named "again" has no id, by which flows and problems name each element'],
    },
    {
      name: "the process",
      source: diagramOf('<bpmn:process name="P" />'),
      says: ['d.bpmn:1 (bpmn:Process): a bpmn:Process named "P" has no id, by which flows and problems name each element'],
    },
    {
      name: "a second process",
      source: diagramOf('<bpmn:process id="p" />\n<bpmn:process name="Q" />'),
      says: ['d.bpmn:1 (bpmn:Process): a bpmn:Process named "Q" has no id, by which flows and problems name each element'],
    },
  ])("reports $name that has no id", async ({ source, says }) => {
    expect(await problemsOf(source)).toEqual([...says]);
  });

  test("ignores what isn't part of a workflow's flow, with or without an id", async () => {
    const source = diagramOf(
      '<bpmn:message name="m" />\n<bpmn:process id="p">\n<bpmn:textAnnotation><bpmn:text>A note</bpmn:text></bpmn:textAnnotation>\n</bpmn:process>',
    );
    expect(await read(source)).toMatchObject({ diagnostics: [], diagram: { nodes: [], flows: [] } });
  });

  /** bpmn-moddle gives none of these today. Each used to be skipped, so a later version giving one would have hidden the problem. */
  test.each([
    { name: "a warning without a message", file: { rootElement: {}, warnings: [{}] }, at: '["warnings"][0]["message"]' },
    { name: "root elements that aren't a list", file: { rootElement: { rootElements: "p" }, warnings: [] }, at: '["rootElement"]["rootElements"]' },
    {
      name: "a step whose id isn't text",
      file: { rootElement: { rootElements: [{ $type: "bpmn:Process", id: "p", flowElements: [{ $type: "bpmn:Task", id: 1 }] }] }, warnings: [] },
      at: '["id"]',
    },
  ])("reports $name, should bpmn-moddle ever read a file that way", async ({ file, at }) => {
    // `new BpmnModdle` answers an instance of a class bpmn-moddle keeps to itself, so its prototype is reached through one.
    const moddle: BpmnModdle = Object.getPrototypeOf(new BpmnModdle({}));
    const fromXML = spyOn(moddle, "fromXML").mockResolvedValue(file);
    try {
      expect(await problemsOf(diagramOf(""))).toEqual([
        expect.stringContaining("d.bpmn:1 (bpmn:definitions): bpmn-moddle read the file into a form this compiler doesn't know: "),
      ]);
      expect(await problemsOf(diagramOf(""))).toEqual([expect.stringContaining(at)]);
    } finally {
      fromXML.mockRestore();
    }
  });
});
