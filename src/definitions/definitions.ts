import { Result, Schema, SchemaIssue } from "effect";

/**
 * What the compiler reads from the values a workflow package exports. They are built with
 * `@jive-sh/workflow-platform`'s Effect API (its `RunnableStep`, `TaskSchema` and `WorkflowDefinition`), and these
 * schemas decode only the parts a diagram binds to, so the step's code and other properties pass untouched.
 */
const EndStates = Schema.NonEmptyArray(Schema.String);

const isFunction = (value: unknown): value is (...args: ReadonlyArray<never>) => unknown => typeof value === "function";

/** A code or agent step a worker runs: the platform's `RunnableStep`. */
const RunnableStep = Schema.Struct({
  kind: Schema.Literals(["code", "agent"]),
  endStates: EndStates,
  run: Schema.declare(isFunction),
  // An inputs gate's (`step.inputsChanged`): the workflow's end states a turn settles its fingerprint by.
  inputsSettledBy: Schema.optionalKey(Schema.Array(Schema.String)),
  // The workflow's resources its access names. A step written as a plain object may have no access.
  access: Schema.optionalKey(Schema.Struct({ resources: Schema.optionalKey(Schema.Array(Schema.String)) })),
});

/** A task schema: the platform's `TaskSchema`, its attribute fields an Effect Schema struct. */
const TaskSchema = Schema.Struct({
  fields: Schema.declare(Schema.isSchema),
  files: Schema.Array(Schema.String),
});

/** What a `!workflow` line names: everything about a workflow but its flow, which the diagram supplies. */
const WorkflowSettings = Schema.Struct({
  task: TaskSchema,
  endStates: EndStates,
  budgets: Schema.Struct({ agents: Schema.Number, cpu: Schema.Number }),
  // The resources it depends on; the generated workflow spreads the settings, so they reach its graph from there.
  resources: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ provider: Schema.NonEmptyString, type: Schema.NonEmptyString }))),
});

/** A built workflow another package published: the platform's `WorkflowDefinition`. */
const BuiltWorkflow = Schema.Struct({
  name: Schema.String,
  endStates: EndStates,
  graph: Schema.Struct({
    name: Schema.String,
    events: Schema.optionalKey(Schema.Array(Schema.Struct({ kind: Schema.String, resumes: Schema.optionalKey(Schema.String) }))),
  }),
  task: TaskSchema,
});

/** A task's attribute fields, read from its schema: for each, whether it is a list (whose entries can become tasks). */
export interface TaskFields {
  readonly fields: ReadonlyMap<string, { readonly list: boolean }>;
}

/** One export of a module, as the validator sees it. A task is identified by its fields schema, the same object wherever it is used. */
export type ExportedValue =
  | { readonly _tag: "RunnableStep"; readonly kind: "code" | "agent"; readonly endStates: ReadonlyArray<string>; readonly inputsSettledBy: ReadonlyArray<string>; readonly resources: ReadonlyArray<string> }
  | { readonly _tag: "TaskSchema"; readonly fieldsSchema: Schema.Top; readonly task: TaskFields }
  | { readonly _tag: "WorkflowSettings"; readonly endStates: ReadonlyArray<string>; readonly resources: ReadonlyArray<string>; readonly fieldsSchema: Schema.Top; readonly task: TaskFields }
  /** `endStates` are those a parent's step ends in; `resumedEndStates`, which a change event of its resumes, the step waits at. */
  | { readonly _tag: "BuiltWorkflow"; readonly endStates: ReadonlyArray<string>; readonly resumedEndStates: ReadonlyArray<string>; readonly task: TaskFields }
  /** Any other value, such as a timer's turn fields (`jive:turn`): kept as it is, with why it is no step, workflow or schema. */
  | { readonly _tag: "NotADefinition"; readonly reason: string; readonly value: unknown };

/** The exports a diagram can bind to: the package's `src/index.ts`, and each module a `!workflow` line names. */
export interface PackageDefinitions {
  readonly indexModulePath: string;
  readonly indexExports: ReadonlyMap<string, ExportedValue>;
  readonly workflowModules: ReadonlyMap<string, ModuleExports>;
  /** The workflows this package's diagrams define, by the export their `!workflow` line names; another diagram's step can run one. */
  readonly diagramWorkflows: ReadonlyMap<string, { readonly endStates: ReadonlyArray<string>; readonly resumedEndStates: ReadonlyArray<string> }>;
}

export type ModuleExports =
  | { readonly _tag: "Loaded"; readonly exports: ReadonlyMap<string, ExportedValue> }
  | { readonly _tag: "NotLoadable"; readonly reason: string };

const formatIssue = SchemaIssue.makeFormatterDefault();
const decodeRunnableStep = Schema.decodeUnknownResult(RunnableStep);
const decodeTaskSchema = Schema.decodeUnknownResult(TaskSchema);
const decodeWorkflowSettings = Schema.decodeUnknownResult(WorkflowSettings);
const decodeBuiltWorkflow = Schema.decodeUnknownResult(BuiltWorkflow);

const taskFieldsOf = (fieldsSchema: Schema.Top): TaskFields => {
  const ast = fieldsSchema.ast;
  if (ast._tag !== "Objects") return { fields: new Map() };
  return {
    fields: new Map(ast.propertySignatures.map((property) => [String(property.name), { list: property.type._tag === "Arrays" }])),
  };
};

export const decodeExportedValue = (value: unknown): ExportedValue => {
  const builtWorkflow = decodeBuiltWorkflow(value);
  if (Result.isSuccess(builtWorkflow)) {
    const resumed = (builtWorkflow.success.graph.events ?? []).flatMap((event) => (event.kind === "change" && event.resumes !== undefined ? [event.resumes] : []));
    return {
      _tag: "BuiltWorkflow",
      endStates: builtWorkflow.success.endStates.filter((endState) => !resumed.includes(endState)),
      resumedEndStates: resumed,
      task: taskFieldsOf(builtWorkflow.success.task.fields),
    };
  }
  const settings = decodeWorkflowSettings(value);
  if (Result.isSuccess(settings)) {
    return {
      _tag: "WorkflowSettings",
      endStates: settings.success.endStates,
      resources: Object.keys(settings.success.resources ?? {}),
      fieldsSchema: settings.success.task.fields,
      task: taskFieldsOf(settings.success.task.fields),
    };
  }
  const taskSchema = decodeTaskSchema(value);
  if (Result.isSuccess(taskSchema)) return { _tag: "TaskSchema", fieldsSchema: taskSchema.success.fields, task: taskFieldsOf(taskSchema.success.fields) };
  const step = decodeRunnableStep(value);
  if (Result.isSuccess(step)) return { _tag: "RunnableStep", kind: step.success.kind, endStates: step.success.endStates, inputsSettledBy: step.success.inputsSettledBy ?? [], resources: step.success.access?.resources ?? [] };
  return { _tag: "NotADefinition", reason: formatIssue(step.failure.issue), value };
};
