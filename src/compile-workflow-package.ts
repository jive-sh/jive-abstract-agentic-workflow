import { Array as Arr, Data, Effect, FileSystem, Option, Path, pipe, Result, Schema } from "effect";
import { emitPackageWorkflowNames, emitPackageWorkflows, PACKAGE_WORKFLOWS_MODULE } from "./emit-package-workflows";
import { definitionPath, emitWorkflowDefinition, type GeneratedFile } from "./emit-workflow-definition";
import { decodeExportedValue, type ModuleExports, type PackageDefinitions } from "./definitions/definitions";
import { readWorkflowDiagram } from "./bpmn/read-workflow-diagram";
import type { WorkflowDiagram } from "./bpmn/workflow-diagram";
import type { Diagnostic } from "./diagnostic";
import { ModuleLoader } from "./module-loader/interface";
import type { WorkflowGraph } from "./workflow-graph/graph";
import { validateWorkflowDiagram } from "./workflow-graph/validate-workflow-diagram";
import { WorkflowManifest, workflowPackageOf } from "./workflow-package";

/** Where a workflow package keeps its diagrams, and the module its steps are exported from. Relative to its root. */
export const WORKFLOWS_FOLDER = "workflows";
export const INDEX_MODULE = "./src/index.ts";

export class WorkflowContractInvalid extends Data.TaggedError("WorkflowContractInvalid")<{
  readonly diagnostics: ReadonlyArray<Diagnostic>;
}> {}

const loadModuleExports = Effect.fn("loadModuleExports")(function* (input: { readonly packageRoot: string; readonly modulePath: string }) {
  const path = yield* Path.Path;
  const loader = yield* ModuleLoader;
  const loaded = yield* Effect.result(Effect.gen(() => loader.loadExports(path.resolve(input.packageRoot, input.modulePath))));
  if (Result.isFailure(loaded)) {
    const notLoadable: ModuleExports = { _tag: "NotLoadable", reason: loaded.failure.reason };
    return notLoadable;
  }
  const exports = new Map([...loaded.success].map(([name, value]) => [name, decodeExportedValue(value)] as const));
  const moduleExports: ModuleExports = { _tag: "Loaded", exports };
  return moduleExports;
});

/** The workflow a diagram defines: the settings its process names with jive:export, from the module jive:module names. */
const workflowOf = (diagram: WorkflowDiagram) =>
  Option.flatMap(diagram.process, (process) =>
    Option.zipWith(process.exportName, process.modulePath, (exportName, modulePath) => ({ exportName, modulePath })),
  );

/** Each diagram's process that names an export, with its file. */
const exportsOf = (diagrams: ReadonlyArray<WorkflowDiagram>) =>
  diagrams.flatMap(({ file, process: maybeProcess }) =>
    Option.toArray(Option.flatMap(maybeProcess, (process) => Option.map(process.exportName, (exportName) => ({ file, process, exportName })))),
  );

/** A problem for a diagram whose definition would be written where the list of the package's workflows is, which is written last. */
const listExportProblems = (diagrams: ReadonlyArray<WorkflowDiagram>): ReadonlyArray<Diagnostic> =>
  exportsOf(diagrams)
    .filter(({ exportName }) => definitionPath(exportName) === PACKAGE_WORKFLOWS_MODULE)
    .map(({ file, process, exportName }) => ({
      file,
      line: process.line,
      element: process.id,
      message:
        `jive:export="${exportName}" would compile into ${PACKAGE_WORKFLOWS_MODULE}, which lists the package's workflows:` +
        " the list would take the definition's place, so give the workflow another export",
    }));

/** A problem for each diagram that names the export of one before it, since both would compile into one file. */
const sharedExportProblems = (diagrams: ReadonlyArray<WorkflowDiagram>): ReadonlyArray<Diagnostic> => {
  const workflows = exportsOf(diagrams);
  return workflows.flatMap(({ file, process, exportName }, index) =>
    Option.match(
      Arr.findFirst(workflows.slice(0, index), (earlier) => earlier.exportName === exportName),
      {
        onNone: () => [],
        onSome: (first) => [
          {
            file,
            line: process.line,
            element: process.id,
            message:
              `jive:export="${exportName}" is the export of ${first.file} too, at line ${first.process.line}:` +
              ` both would compile into ${definitionPath(exportName)}, so each diagram names an export of its own`,
          },
        ],
      },
    ),
  );
};

/**
 * Compiles every BPMN diagram in a workflow package's `workflows/` folder: reads it, validates it against the definitions
 * the package exports, and returns one generated workflow definition per diagram, the module listing them and the module
 * of their names. Fails with every diagnostic of every diagram when any check fails, and then returns no files.
 */
export const compileWorkflowPackage = Effect.fn("compileWorkflowPackage")(function* (input: {
  readonly packageRoot: string;
  /** The `remote.origin.url` of the git repository the package is built in: the repository its definitions name when its manifest names none. */
  readonly maybeGitRemoteUrl: Option.Option<string>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const manifest = yield* fileSystem.readFileString(path.join(input.packageRoot, "package.json")).pipe(Effect.flatMap(Schema.decodeEffect(WorkflowManifest)));
  const maybeSourcePackage = Option.some(workflowPackageOf({ manifest, maybeGitRemoteUrl: input.maybeGitRemoteUrl }));
  const workflowsFolder = path.join(input.packageRoot, WORKFLOWS_FOLDER);
  const diagramFiles = (yield* fileSystem.readDirectory(workflowsFolder)).filter((name) => name.endsWith(".bpmn")).sort();
  const parsed = yield* Effect.forEach(diagramFiles, (name) =>
    Effect.flatMap(fileSystem.readFileString(path.join(workflowsFolder, name)), (source) =>
      readWorkflowDiagram({ file: `${WORKFLOWS_FOLDER}/${name}`, source }),
    ),
  );

  const indexExports = yield* loadModuleExports({ packageRoot: input.packageRoot, modulePath: INDEX_MODULE });
  if (indexExports._tag === "NotLoadable") {
    return yield* new WorkflowContractInvalid({
      diagnostics: [{ file: INDEX_MODULE, line: 1, element: "src/index.ts", message: `the package's steps can't be loaded: ${indexExports.reason}` }],
    });
  }
  const modulePaths = [...new Set(parsed.flatMap(({ diagram }) => Option.toArray(Option.map(workflowOf(diagram), (workflow) => workflow.modulePath))))];
  const workflowModules = new Map(
    yield* Effect.forEach(modulePaths, (modulePath) =>
      Effect.map(loadModuleExports({ packageRoot: input.packageRoot, modulePath }), (exports) => [modulePath, exports] as const),
    ),
  );
  const diagramWorkflows = new Map(
    parsed.flatMap(({ diagram }) =>
      Option.toArray(workflowOf(diagram)).flatMap((directive) => {
        const maybeSettings = pipe(
          Option.fromUndefinedOr(workflowModules.get(directive.modulePath)),
          Option.flatMap((module) => (module._tag === "Loaded" ? Option.fromUndefinedOr(module.exports.get(directive.exportName)) : Option.none())),
        );
        // Settings that aren't there, or aren't settings, are reported when their own diagram is validated below.
        if (Option.isNone(maybeSettings) || maybeSettings.value._tag !== "WorkflowSettings") return [];
        const { endStates } = maybeSettings.value;
        // An end state one of its own change events resumes is no end of a parent's step: the parent waits there.
        const resumed = diagram.nodes.flatMap((node) => (node._tag === "StartEvent" ? Option.toArray(node.resumes) : []));
        return [[directive.exportName, { endStates: endStates.filter((endState) => !resumed.includes(endState)), resumedEndStates: resumed }] as const];
      }),
    ),
  );
  const definitions: PackageDefinitions = { indexModulePath: INDEX_MODULE, indexExports: indexExports.exports, workflowModules, diagramWorkflows };

  const diagrams = parsed.map(({ diagram }) => diagram);
  const diagnostics: Array<Diagnostic> = [...listExportProblems(diagrams), ...sharedExportProblems(diagrams)];
  const graphs: Array<WorkflowGraph> = [];
  for (const { diagram, diagnostics: parseDiagnostics } of parsed) {
    if (parseDiagnostics.length > 0) {
      diagnostics.push(...parseDiagnostics);
      continue;
    }
    const validated = validateWorkflowDiagram({ diagram, definitions });
    if (Result.isFailure(validated)) {
      diagnostics.push(...validated.failure);
      continue;
    }
    graphs.push(validated.success);
  }
  if (diagnostics.length > 0) return yield* new WorkflowContractInvalid({ diagnostics });
  const files: ReadonlyArray<GeneratedFile> = [
    ...graphs.map((graph) => emitWorkflowDefinition({ graph, indexModulePath: INDEX_MODULE, maybeSourcePackage })),
    emitPackageWorkflows({ graphs }),
    emitPackageWorkflowNames({ graphs }),
  ];
  return files;
});

/** Writes the compiled files into the package, replacing earlier output of the same workflow. */
export const writeGeneratedFiles = Effect.fn("writeGeneratedFiles")(function* (input: {
  readonly packageRoot: string;
  readonly files: ReadonlyArray<GeneratedFile>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const file of input.files) {
    const target = path.join(input.packageRoot, file.path);
    yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
    yield* fileSystem.writeFileString(target, file.contents);
  }
});
