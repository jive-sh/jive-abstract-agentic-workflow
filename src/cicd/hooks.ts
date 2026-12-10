import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { Effect, FileSystem, Layer, Option, Path, pipe, Schema } from "effect";
import { makeCicdCommandFactory, OSPlatform, OSPlatformImpl, packageRootDir } from "jive-abstract-library";
import { compileWorkflowPackage, writeGeneratedFiles } from "../compile-workflow-package";
import { formatDiagnostic } from "../diagnostic";
import { PACKAGE_WORKFLOW_NAMES_MODULE, PACKAGE_WORKFLOWS_MODULE } from "../emit-package-workflows";
import { ModuleLoaderLive } from "../module-loader/impl";

/**
 * The hooks of a workflow package. Its deploy only publishes a library, which an organization installs its workflows from, so
 * each hook is jive-abstract-library's, run through its installed `jive-library` CLI, and the build adds two steps:
 * compiling the diagrams into `src/generated/` first, and exporting their list from the built package as `<package>/workflows`
 * and their names as `<package>/workflow-names`.
 */

const LIBRARY_CLI = "jive-library";
const BUILT_PACKAGE_JSON = "dist/base/package.json";
/** The subpath an organization imports a package's workflows from. */
export const WORKFLOWS_EXPORT = "./workflows";
/** The subpath an organization's `convex.config.ts` imports the package's workflow names from, a module that imports nothing. */
export const WORKFLOW_NAMES_EXPORT = "./workflow-names";

const hookLayer = pipe(OSPlatformImpl.Layer, Layer.provideMerge(BunFileSystem.layer));
const { makeCicdCommand } = makeCicdCommandFactory(hookLayer);

/** Runs one of jive-abstract-library's hooks with this process's input and output, so get-config's stdout is its own. */
function* runLibraryHook(hook: string) {
  const osPlatform = yield* OSPlatform;
  const maybeCli = yield* osPlatform.findExecutable(LIBRARY_CLI);
  if (Option.isNone(maybeCli)) {
    return yield* Effect.fail(
      `${LIBRARY_CLI} is not on PATH: a workflow package runs jive-abstract-library's hooks through jive-abstract-agentic-workflow;`
      + ` run the hook as \`bun run jive:cicd:<hook>\`, which puts node_modules/.bin on PATH`,
    );
  }
  yield* Effect.logInfo(`Running jive-abstract-library's ${hook} hook: ${maybeCli.value} cicd ${hook}`);
  const { exitCode } = yield* osPlatform.spawnProcess({ command: maybeCli.value, args: ["cicd", hook], stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  if (exitCode !== 0) return yield* Effect.fail(`${LIBRARY_CLI} cicd ${hook} exited with code ${exitCode}`);
}

/** The `remote.origin.url` of the git repository the package is built in, which jive-abstract-library publishes as its `repository`. */
function* gitRemoteUrl(packageRoot: string) {
  const osPlatform = yield* OSPlatform;
  const { exitCode, stdout } = yield* osPlatform.spawnProcess({ command: "git", args: ["config", "--get", "remote.origin.url"], cwd: packageRoot });
  const url = stdout.trim();
  return exitCode === 0 && url !== "" ? Option.some(url) : Option.none<string>();
}

function* compileStep() {
  const packageRoot = yield* packageRootDir;
  const maybeGitRemoteUrl = yield* gitRemoteUrl(packageRoot);
  const files = yield* pipe(
    compileWorkflowPackage({ packageRoot, maybeGitRemoteUrl }),
    Effect.mapError((failure) =>
      failure._tag === "WorkflowContractInvalid"
        ? `the workflow diagrams don't match the package's code:\n${failure.diagnostics.map(formatDiagnostic).join("\n")}`
        : `the workflow diagrams can't be read: ${failure.message}`,
    ),
    Effect.provide([BunPath.layer, ModuleLoaderLive]),
  );
  yield* pipe(writeGeneratedFiles({ packageRoot, files }), Effect.provide(BunPath.layer), Effect.mapError((error) => error.message));
  yield* Effect.logInfo(`Compiled the workflow diagrams into ${files.map((file) => file.path).join(", ")}`);
}

const BuiltPackageJson = Schema.fromJsonString(
  Schema.StructWithRest(Schema.Struct({ exports: Schema.Record(Schema.String, Schema.Unknown) }), [Schema.Record(Schema.String, Schema.Unknown)]),
);

/** Adds the package's workflows and their names to the built package's exports, beside the `.` entry jive-abstract-library wrote. */
function* exportWorkflowsStep() {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* pipe(Path.Path, Effect.provide(BunPath.layer));
  const builtPath = path.join(yield* packageRootDir, BUILT_PACKAGE_JSON);
  const built = yield* pipe(
    fileSystem.readFileString(builtPath),
    Effect.flatMap(Schema.decodeEffect(BuiltPackageJson)),
    Effect.mapError((error) => `${BUILT_PACKAGE_JSON} can't be read: ${error.message}`),
  );
  const withWorkflows = {
    ...built,
    exports: { ...built.exports, [WORKFLOWS_EXPORT]: `./${PACKAGE_WORKFLOWS_MODULE}`, [WORKFLOW_NAMES_EXPORT]: `./${PACKAGE_WORKFLOW_NAMES_MODULE}` },
  };
  yield* pipe(fileSystem.writeFileString(builtPath, `${JSON.stringify(withWorkflows, null, 2)}\n`), Effect.mapError((error) => error.message));
}

const delegatingHook = (hook: string, description: string) =>
  makeCicdCommand(hook, description, function* () {
    yield* runLibraryHook(hook);
  });

/** The six hooks Jive's reusable pipeline calls, by the names `CICD_API.md` gives them. */
export const cicd = {
  "get-config": delegatingHook("get-config", "print the validated jive config, as jive-abstract-library does"),
  build: makeCicdCommand(
    "build",
    "compile workflows/*.bpmn into src/generated/, build the library with jive-abstract-library, then export the workflows as <package>/workflows and their names as <package>/workflow-names",
    function* () {
      yield* compileStep();
      yield* runLibraryHook("build");
      yield* exportWorkflowsStep();
    },
  ),
  audit: delegatingHook("audit", "jive-abstract-library's audit"),
  "deploy-plan": delegatingHook("deploy-plan", "print whether this environment has a version to publish, as jive-abstract-library decides it"),
  "upload-artifacts": delegatingHook("upload-artifacts", "jive-abstract-library's upload-artifacts"),
  deploy: delegatingHook("deploy", "publish the workflow package as a library"),
};

/** Compiles the diagrams without building, for a developer to see the generated code and any diagnostics. */
export const compileCommand = makeCicdCommand("compile", "compile workflows/*.bpmn into src/generated/", compileStep);
