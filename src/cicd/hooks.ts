import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { Effect, FileSystem, Formatter, Layer, Option, Path, pipe, Schema, String as Str } from "effect";
import {
  makeCicdCommandFactory,
  OSPlatform,
  OSPlatformImpl,
  packageRootDir,
  runLibraryHook,
  SPAWN_PROCESS_DEFAULTS,
  type LibraryHook,
} from "jive-abstract-library";
import { name as PACKAGE_NAME } from "../../package.json";
import { compileWorkflowPackage, writeGeneratedFiles } from "../compile-workflow-package";
import { formatDiagnostic } from "../diagnostic";
import { PACKAGE_WORKFLOW_NAMES_MODULE, PACKAGE_WORKFLOWS_MODULE } from "../emit-package-workflows";
import { ModuleLoaderLive } from "../module-loader/impl";

/**
 * The hooks of a workflow package. Its deploy only publishes a library, which an organization installs its workflows from, so
 * each hook is jive-abstract-library's, run with its `runLibraryHook`, and the build adds two steps:
 * compiling the diagrams into `src/generated/` first, and exporting their list from the built package as `<package>/workflows`
 * and their names as `<package>/workflow-names`.
 */

const BUILT_PACKAGE_JSON = "dist/base/package.json";
/** The subpath an organization imports a package's workflows from. */
export const WORKFLOWS_EXPORT = "./workflows";
/** The subpath an organization's `convex.config.ts` imports the package's workflow names from, a module that imports nothing. */
export const WORKFLOW_NAMES_EXPORT = "./workflow-names";

const hookLayer = pipe(OSPlatformImpl.Layer, Layer.provideMerge(BunFileSystem.layer));
const { makeCicdCommand } = makeCicdCommandFactory(hookLayer, { abstraction: PACKAGE_NAME });

/** The exit code `git config --get` documents for a key that isn't set, as in a package without a git remote. */
const GIT_CONFIG_NOT_SET = 1;

/** The `remote.origin.url` of the git repository the package is built in, which jive-abstract-library publishes as its `repository`. */
function* gitRemoteUrl(packageRoot: string) {
  const osPlatform = yield* OSPlatform;
  const { exitCode, stdout, stderr } = yield* osPlatform.spawnProcess({
    ...SPAWN_PROCESS_DEFAULTS,
    command: "git",
    args: ["config", "--get", "remote.origin.url"],
    maybeCwd: Option.some(packageRoot),
  });
  if (exitCode === GIT_CONFIG_NOT_SET) return Option.none();
  if (exitCode !== 0) return yield* Effect.fail(`the package's git remote can't be read: git config exited with code ${exitCode}: ${stderr.trim()}`);
  return Option.liftPredicate(stdout.trim(), Str.isNonEmpty);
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
  yield* pipe(
    writeGeneratedFiles({ packageRoot, files }),
    Effect.provide(BunPath.layer),
    Effect.mapError((error) => error.message),
  );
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
  yield* pipe(
    fileSystem.writeFileString(builtPath, `${Formatter.formatJson(withWorkflows, { space: 2 })}\n`),
    Effect.mapError((error) => error.message),
  );
}

const delegatingHook = (hook: LibraryHook, description: string) =>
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
  audit: delegatingHook("audit", "type-check, test, lint and format-check the package's code, as jive-abstract-library does"),
  "deploy-plan": delegatingHook("deploy-plan", "print whether this environment has a version to publish, as jive-abstract-library decides it"),
  "upload-artifacts": delegatingHook("upload-artifacts", "jive-abstract-library's upload-artifacts"),
  deploy: delegatingHook("deploy", "publish the workflow package as a library"),
};

/** Compiles the diagrams without building, for a developer to see the generated code and any diagnostics. */
export const compileCommand = makeCicdCommand("compile", "compile workflows/*.bpmn into src/generated/", compileStep);
