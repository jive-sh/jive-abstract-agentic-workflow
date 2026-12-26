import { Option, Schema } from "effect";
import { SourcePackage } from "./workflow-package";
import type { LineSource, LineTarget, WorkflowEvent, WorkflowGraph, WorkflowLine, WorkflowStep } from "./workflow-graph/graph";

/** A file the compiler writes into the workflow package, at a path relative to the package root. */
export interface GeneratedFile {
  readonly path: string;
  readonly contents: string;
}

export const PLATFORM_MODULE = "@jive-sh/workflow-platform";
/** Inside `src/`, because a library built with jive-abstract-library publishes its `src/` tree. */
export const GENERATED_FOLDER = "src/generated";
/** The file a workflow is compiled into, named by its export. */
export const definitionPath = (exportName: string): string => `${GENERATED_FOLDER}/${exportName}.ts`;

const literal = (value: unknown): string => JSON.stringify(value);
const encodeSourcePackage = Schema.encodeSync(SourcePackage);

/** `./src/match-a-function.ts`, a path from the package root, imported from a file in `src/generated/`. */
const importFromGeneratedFolder = (modulePath: string): string =>
  `../${modulePath.replace(/^\.\/src\//, "").replace(/\.tsx?$/, "")}`;

const eventLiteral = (event: WorkflowEvent): string => {
  const header = `{ kind: ${literal(event.kind)}${Option.isSome(event.title) ? `, title: ${literal(event.title.value)}` : ""}`;
  switch (event.kind) {
    case "task":
    case "request":
      return `${header}${Option.isSome(event.source) ? `, source: ${literal(event.source.value)}` : ""} }`;
    case "list":
      return `${header}, key: ${literal(event.key)}, leftAs: ${literal(event.leftAs)} }`;
    case "change":
      return Option.match(event.resumes, {
        onNone: () => `${header}, field: ${literal(event.field)} }`,
        onSome: (endState) => `${header}, field: ${literal(event.field)}, resumes: ${literal(endState)} }`,
      });
    case "timer":
      // Its turn task is what the task schema decodes from the export jive:turn names, else from {}; the validator checks both.
      return Option.match(event.turn, {
        onNone: () => `${header}, everyMs: ${event.everyMs} }`,
        onSome: (turn) => `${header}, everyMs: ${event.everyMs}, fields: ${turn} }`,
      });
  }
};

const childLiteral = (step: Extract<WorkflowStep, { kind: "workflow" }>): string => {
  const activity = Option.isSome(step.description)
    ? `, activity: ${literal({ title: step.label, description: step.description.value })}`
    : "";
  const child = `workflow: ${step.exportName}${activity}`;
  const maybeEach = step.each;
  return Option.isSome(maybeEach)
    ? Option.match(step.collect, {
        onNone: () => `step.each({ ${child}, each: ${literal(maybeEach.value)} })`,
        onSome: (collect) =>
          `step.each({ ${child}, each: ${literal(maybeEach.value)}, collect: { endState: ${literal(collect.endState)}, into: ${literal(collect.into)} } })`,
      })
    : step.returns.length > 0
      ? `step.workflow({ ${child}, returns: [${step.returns.map(literal).join(", ")}] })`
      : `step.workflow({ ${child} })`;
};

const stepLiteral = (step: WorkflowStep): string => {
  const value = step.kind === "workflow" ? childLiteral(step) : step.exportName;
  if (!step.diagramLabels.size) return step.kind === "workflow" ? `${step.exportName}: ${value}` : value;
  const labels = literal(Object.fromEntries(step.diagramLabels));
  return `${step.exportName}: Workflow.withOutcomeLabels(${value}, ${labels})`;
};

const sourceLiteral = (from: LineSource): string =>
  from._tag === "Event" ? `{ event: ${literal(from.event)} }` : `{ step: ${literal(from.step)}, endState: ${literal(from.endState)} }`;
const targetLiteral = (to: LineTarget): string =>
  to._tag === "Step" ? `{ step: ${literal(to.step)} }` : `{ end: ${literal(to.endState)} }`;
const lineLiteral = (line: WorkflowLine): string => {
  const cap = Option.isSome(line.limit)
    ? `, limit: { times: ${line.limit.value.times}, giveUp: ${literal(line.limit.value.giveUp)} }`
    : "";
  return `{ from: ${sourceLiteral(line.from)}, to: ${targetLiteral(line.to)}${cap} }`;
};

/**
 * Emits one workflow as a call of the platform's `Workflow.make`: its settings (including resources and model groups)
 * spread from the process export, its events and lines from the diagram, and its steps from the package's
 * exports. The platform's types then check every line against the steps' end states, and its result carries both the
 * graph the Convex component runs and the steps its workers run.
 */
export const emitWorkflowDefinition = (input: {
  readonly graph: WorkflowGraph;
  readonly indexModulePath: string;
  /** The package the definition is compiled from; none leaves it out of the definition. */
  readonly maybeSourcePackage: Option.Option<typeof SourcePackage.Type>;
}): GeneratedFile => {
  const { graph } = input;
  const exportName = graph.workflow.exportName;
  const turns = graph.events.flatMap((event) => (event.kind === "timer" && Option.isSome(event.turn) ? [event.turn.value] : []));
  const fromIndex = [...new Set([...graph.steps.filter((step) => step.kind !== "workflow" || step.definedBy === "index").map((step) => step.exportName), ...turns])];
  const fromDiagrams = graph.steps.flatMap((step) => (step.kind === "workflow" && step.definedBy === "diagram" ? [step.exportName] : []));
  const contents = [
    `// Generated by jive-abstract-agentic-workflow from ${graph.source}. Change the diagram or the step code, never this file.`,
    `import { Workflow } from "${PLATFORM_MODULE}";`,
    ...(fromIndex.length > 0 ? [`import { ${fromIndex.join(", ")} } from "${importFromGeneratedFolder(input.indexModulePath)}";`] : []),
    `import { ${exportName} as settings } from "${importFromGeneratedFolder(graph.workflow.modulePath)}";`,
    ...fromDiagrams.map((name) => `import { ${name} } from "./${name}";`),
    "",
    `export const ${exportName} = Workflow.make({`,
    `  name: ${literal(exportName)},`,
    ...(Option.isSome(graph.title) ? [`  title: ${literal(graph.title.value)},`] : []),
    "  ...settings,",
    ...Option.match(graph.description, { onNone: () => [], onSome: (description) => [`  description: ${literal(description)},`] }),
    ...Option.match(input.maybeSourcePackage, { onNone: () => [], onSome: (sourcePackage) => [`  package: ${literal(encodeSourcePackage(sourcePackage))},`] }),
    "  events: {",
    ...graph.events.map((event) => `    ${literal(event.id)}: ${eventLiteral(event)},`),
    "  },",
    `  steps: (${graph.steps.some((step) => step.kind === "workflow") ? "step" : ""}) => ({`,
    ...graph.steps.map((step) => `    ${stepLiteral(step)},`),
    "  }),",
    "  lines: [",
    ...graph.lines.map((line) => `    ${lineLiteral(line)},`),
    "  ],",
    "});",
    "",
  ].join("\n");
  return { path: definitionPath(exportName), contents };
};
