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
/** An object of the platform's defaults, then what the diagram says. Nothing that may be missing is written when it is. */
const overDefaults = (defaults: string, ...fields: ReadonlyArray<string>): string => `{ ${[`...Workflow.${defaults}`, ...fields].join(", ")} }`;
const maybeField = (name: string, maybeCode: Option.Option<string>): ReadonlyArray<string> =>
  Option.toArray(Option.map(maybeCode, (code) => `${name}: Option.some(${code})`));
const maybeLiteral = (name: string, maybeValue: Option.Option<unknown>) => maybeField(name, Option.map(maybeValue, literal));
const encodeSourcePackage = Schema.encodeSync(SourcePackage);

/** `./src/match-a-function.ts`, a path from the package root, imported from a file in `src/generated/`. */
const importFromGeneratedFolder = (modulePath: string): string => `../${modulePath.replace(/^\.\/src\//, "").replace(/\.tsx?$/, "")}`;

const eventFields = (event: WorkflowEvent): ReadonlyArray<string> => {
  switch (event.kind) {
    case "task":
    case "request":
      return maybeLiteral("maybeSource", event.source);
    case "list":
      return [`key: ${literal(event.key)}`, `leftAs: ${literal(event.leftAs)}`];
    case "change":
      return [`field: ${literal(event.field)}`, ...maybeLiteral("maybeResumes", event.resumes)];
    case "timer":
      // Its turn task is what the task schema decodes from the export jive:turn names, else from {}; the validator checks both.
      return [`everyMs: ${event.everyMs}`, ...Option.toArray(Option.map(event.turn, (turn) => `turnFields: Workflow.turnWith(${turn})`))];
  }
};
const eventLiteral = (event: WorkflowEvent): string =>
  overDefaults("EVENT_DEFAULTS", `kind: ${literal(event.kind)}`, ...maybeLiteral("maybeTitle", event.title), ...eventFields(event));

const childLiteral = (step: Extract<WorkflowStep, { kind: "workflow" }>): string => {
  const maybeActivity = Option.map(step.description, (description) =>
    overDefaults("ACTIVITY_DEFAULTS", `title: ${literal(step.label)}`, `description: ${literal(description)}`),
  );
  const child = [`workflow: ${step.exportName}`, ...maybeField("maybeActivity", maybeActivity)];
  return Option.match(step.each, {
    onNone: () =>
      `step.workflow(${overDefaults("STEP_DEFAULTS", ...child, ...(step.returns.length > 0 ? [`returns: [${step.returns.map(literal).join(", ")}]`] : []))})`,
    onSome: (each) => {
      const maybeCollect = Option.map(step.collect, ({ endState, into }) => `{ endState: ${literal(endState)}, into: ${literal(into)} } as const`);
      return `step.each(${overDefaults("STEP_DEFAULTS", ...child, `each: ${literal(each)}`, ...maybeField("maybeCollect", maybeCollect))})`;
    },
  });
};

const stepLiteral = (step: WorkflowStep): string => {
  const value = step.kind === "workflow" ? childLiteral(step) : step.exportName;
  if (!step.diagramLabels.size) return step.kind === "workflow" ? `${step.exportName}: ${value}` : value;
  const labels = literal(Object.fromEntries(step.diagramLabels));
  return `${step.exportName}: Workflow.withOutcomeLabels(${value}, ${labels})`;
};

const sourceLiteral = (from: LineSource): string =>
  from._tag === "Event" ? `{ event: ${literal(from.event)} }` : `{ step: ${literal(from.step)}, endState: ${literal(from.endState)} }`;
const targetLiteral = (to: LineTarget): string => (to._tag === "Step" ? `{ step: ${literal(to.step)} }` : `{ end: ${literal(to.endState)} }`);
const lineLiteral = (line: WorkflowLine): string => {
  const maybeLimit = Option.map(line.limit, ({ times, giveUp }) => `{ times: ${times}, giveUp: ${literal(giveUp)} } as const`);
  return overDefaults("LINE_DEFAULTS", `from: ${sourceLiteral(line.from)}`, `to: ${targetLiteral(line.to)}`, ...maybeField("maybeLimit", maybeLimit));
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
  const fromIndex = [
    ...new Set([...graph.steps.filter((step) => step.kind !== "workflow" || step.definedBy === "index").map((step) => step.exportName), ...turns]),
  ];
  const fromDiagrams = graph.steps.flatMap((step) => (step.kind === "workflow" && step.definedBy === "diagram" ? [step.exportName] : []));
  const imports = [
    ...(fromIndex.length > 0 ? [`import { ${fromIndex.join(", ")} } from "${importFromGeneratedFolder(input.indexModulePath)}";`] : []),
    `import { ${exportName} as settings } from "${importFromGeneratedFolder(graph.workflow.modulePath)}";`,
    ...fromDiagrams.map((name) => `import { ${name} } from "./${name}";`),
  ];
  const line = (fields: ReadonlyArray<string>) => fields.map((field) => `  ${field},`);
  const definition = [
    `export const ${exportName} = Workflow.make({`,
    "  ...Workflow.WORKFLOW_DEFAULTS,",
    `  name: ${literal(exportName)},`,
    ...line(maybeLiteral("maybeTitle", graph.title)),
    "  ...settings,",
    ...line(maybeLiteral("maybeDescription", graph.description)),
    ...line(maybeLiteral("maybePackage", Option.map(input.maybeSourcePackage, encodeSourcePackage))),
    "  events: {",
    ...graph.events.map((event) => `    ${literal(event.id)}: ${eventLiteral(event)},`),
    "  },",
    `  steps: (${graph.steps.some((step) => step.kind === "workflow") ? "step" : ""}) => ({`,
    ...graph.steps.map((step) => `    ${stepLiteral(step)},`),
    "  }),",
    "  lines: [",
    ...graph.lines.map((each) => `    ${lineLiteral(each)},`),
    "  ],",
    "});",
    "",
  ].join("\n");
  const contents = [
    `// Generated by jive-abstract-agentic-workflow from ${graph.source}. Change the diagram or the step code, never this file.`,
    `import { Workflow } from "${PLATFORM_MODULE}";`,
    // Only where it is used: a package's type check refuses an import nothing uses.
    ...(definition.includes("Option.some(") ? ['import { Option } from "effect";'] : []),
    ...imports,
    "",
    definition,
  ].join("\n");
  return { path: definitionPath(exportName), contents };
};
