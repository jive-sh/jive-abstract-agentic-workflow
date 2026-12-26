import { Effect, Option, Predicate, Result, Schema, SchemaIssue } from "effect";
import { absentAsEmptyList } from "../absent-as-empty-list";

/**
 * What the compiler reads from the values a workflow package exports. They are built with
 * `@jive-sh/workflow-platform`'s Effect API (its `RunnableStep`, `TaskSchema` and `WorkflowDefinition`), and these
 * schemas decode only the parts a diagram binds to, so the step's code and other properties pass untouched.
 */
const NonBlank = Schema.String.check(Schema.isPattern(/\S/));
const EndStates = Schema.NonEmptyArray(NonBlank).check(Schema.isUnique());

const isFunction = (value: unknown): value is (...args: ReadonlyArray<never>) => unknown => typeof value === "function";
/** The platform's `TaskSchema.make` takes only a schema that decodes on its own, without a service. */
const isFieldsSchema = (value: unknown): value is Schema.Codec<unknown> => Schema.isSchema(value);

/** A code or agent step a worker runs: the platform's `RunnableStep`. */
const RunnableStep = Schema.Struct({
  kind: Schema.Literals(["code", "agent"]),
  endStates: EndStates,
  outcomeLabels: Schema.OptionFromOptionalKey(Schema.ReadonlyMap(NonBlank, NonBlank)),
  modelGroup: Schema.OptionFromOptionalKey(Schema.String),
  activity: Schema.OptionFromOptionalKey(Schema.Struct({ kind: Schema.OptionFromOptionalKey(Schema.Literals(["decision", "human"])) })),
  run: Schema.declare(isFunction),
  // An inputs gate's (`step.inputsChanged`): the workflow's end states a turn settles its fingerprint by.
  inputsSettledBy: absentAsEmptyList(Schema.String),
  // The workflow's resources its access names. A step written as a plain object may have no access.
  access: Schema.Struct({ resources: absentAsEmptyList(Schema.String) }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});

/** A task schema: the platform's `TaskSchema`, its attribute fields an Effect Schema struct. */
const TaskSchema = Schema.Struct({
  fields: Schema.declare(isFieldsSchema),
  files: Schema.Array(Schema.String),
});

/** Read the shape here. The platform checks the group names, choices and resource interfaces. */
const ModelGroup = Schema.Struct({
  kind: Schema.String,
  maybeTitle: Schema.OptionFromOptionalKey(Schema.String),
  choices: Schema.Array(Schema.Struct({ resource: Schema.String, model: Schema.String })),
}).pipe(Schema.encodeKeys({ maybeTitle: "title" }));

/** Everything about a workflow but its flow, which the diagram supplies. */
const WorkflowSettings = Schema.Struct({
  task: TaskSchema,
  endStates: EndStates,
  budgets: Schema.Struct({ agents: Schema.Number, cpu: Schema.Number }),
  // The resources it depends on; the generated workflow spreads the settings, so they reach its graph from there.
  resources: Schema.Record(Schema.String, Schema.Struct({ provider: Schema.NonEmptyString, type: Schema.NonEmptyString })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({})),
  ),
  // Decode each group separately so malformed choices can be reported at every step that uses them.
  modelGroups: Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});

/** A group, and a step's use of one, in the form the platform's `modelGroupDeclarationProblems` takes. */
export const encodeModelGroup = Schema.encodeSync(ModelGroup);
export const encodeModelUse = Schema.encodeSync(Schema.Struct({ activity: RunnableStep.fields.activity, modelGroup: RunnableStep.fields.modelGroup }));

/** A built workflow another package published: the platform's `WorkflowDefinition`. */
const BuiltWorkflow = Schema.Struct({
  name: Schema.String,
  endStates: EndStates,
  graph: Schema.Struct({
    name: Schema.String,
    events: absentAsEmptyList(Schema.Struct({ kind: Schema.String, resumes: Schema.OptionFromOptionalKey(Schema.String) })),
  }),
  task: TaskSchema,
});

/** A task's attribute fields, read from its schema: for each, whether it is a list (whose entries can become tasks). */
export interface TaskFields {
  readonly fields: ReadonlyMap<string, { readonly list: boolean }>;
}

/** One export of a module, as the validator sees it. A task is identified by its fields schema, the same object wherever it is used. */
export type ExportedValue =
  | (Pick<typeof RunnableStep.Type, "kind" | "endStates" | "inputsSettledBy"> & {
      readonly _tag: "RunnableStep";
      readonly maybeOutcomeLabels: (typeof RunnableStep.Type)["outcomeLabels"];
      readonly maybeModelGroup: (typeof RunnableStep.Type)["modelGroup"];
      readonly maybeActivity: (typeof RunnableStep.Type)["activity"];
      readonly resources: ReadonlyArray<string>;
    })
  | { readonly _tag: "TaskSchema"; readonly fieldsSchema: Schema.Codec<unknown>; readonly task: TaskFields }
  | (Pick<typeof WorkflowSettings.Type, "endStates" | "resources"> & {
      readonly _tag: "WorkflowSettings";
      readonly fieldsSchema: Schema.Codec<unknown>;
      readonly task: TaskFields;
      readonly modelGroups: Readonly<Record<string, typeof ModelGroup.Type>>;
      readonly invalidGroups: ReadonlyMap<string, string>;
    })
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
const decodeModelGroup = Schema.decodeUnknownResult(ModelGroup);
const decodeBuiltWorkflow = Schema.decodeUnknownResult(BuiltWorkflow);

const taskFieldsOf = ({ ast }: Schema.Codec<unknown>): TaskFields => {
  if (ast._tag !== "Objects") return { fields: new Map() };
  return {
    fields: new Map(ast.propertySignatures.map((property) => [String(property.name), { list: property.type._tag === "Arrays" }])),
  };
};

export const decodeExportedValue = (value: unknown): ExportedValue => {
  const builtWorkflow = decodeBuiltWorkflow(value);
  if (Result.isSuccess(builtWorkflow)) {
    const resumed = builtWorkflow.success.graph.events.flatMap((event) => (event.kind === "change" ? Option.toArray(event.resumes) : []));
    return {
      _tag: "BuiltWorkflow",
      endStates: builtWorkflow.success.endStates.filter((endState) => !resumed.includes(endState)),
      resumedEndStates: resumed,
      task: taskFieldsOf(builtWorkflow.success.task.fields),
    };
  }
  const settings = decodeWorkflowSettings(value);
  if (Result.isSuccess(settings)) {
    const modelGroups = new Map<string, typeof ModelGroup.Type>();
    const invalidGroups = new Map<string, string>();
    for (const [id, group] of Object.entries(settings.success.modelGroups)) {
      const decoded = decodeModelGroup(group);
      if (Result.isSuccess(decoded)) modelGroups.set(id, decoded.success);
      else invalidGroups.set(id, formatIssue(decoded.failure.issue));
    }
    return {
      _tag: "WorkflowSettings",
      endStates: settings.success.endStates,
      resources: settings.success.resources,
      modelGroups: Object.fromEntries(modelGroups),
      invalidGroups,
      fieldsSchema: settings.success.task.fields,
      task: taskFieldsOf(settings.success.task.fields),
    };
  }
  const taskSchema = decodeTaskSchema(value);
  if (Result.isSuccess(taskSchema)) return { _tag: "TaskSchema", fieldsSchema: taskSchema.success.fields, task: taskFieldsOf(taskSchema.success.fields) };
  const step = decodeRunnableStep(value);
  if (Result.isSuccess(step)) {
    const { kind, endStates, inputsSettledBy, access } = step.success;
    return {
      _tag: "RunnableStep",
      kind,
      endStates,
      maybeOutcomeLabels: step.success.outcomeLabels,
      maybeModelGroup: step.success.modelGroup,
      maybeActivity: step.success.activity,
      inputsSettledBy,
      resources: access.resources,
    };
  }
  if (Predicate.isObjectOrArray(value) && "task" in value && "budgets" in value) {
    return { _tag: "NotADefinition", reason: formatIssue(settings.failure.issue), value };
  }
  return { _tag: "NotADefinition", reason: formatIssue(step.failure.issue), value };
};
