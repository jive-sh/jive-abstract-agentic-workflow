import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { Effect, FileSystem, Formatter, Layer, Option, Path, pipe, Record, Schema, String as Str } from "effect";
import {
  currentEnvironment,
  loadPackageJson,
  makeCicdCommandFactory,
  OSPlatform,
  OSPlatformImpl,
  PackageJsonSchema,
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
import { auditWorkflowBoundary, formatBoundaryAuditFailure } from "../workflow-boundary-audit";

/**
 * The hooks of a workflow package. Its deploy only publishes a library, which an organization installs its workflows from, so
 * each hook is jive-abstract-library's, run with its `runLibraryHook`, and the build adds two steps:
 * compiling the diagrams into `src/generated/` first, and exporting their list from the built package as `<package>/workflows`
 * and their names as `<package>/workflow-names`.
 */

const BUILT_PACKAGE_JSON = "dist/base/package.json";
const BUILD_TARGET_ENV_VAR_NAME = "JIVE_BUILD_TARGET";
const CROSS_COMPILE_ONLY_TARGETS = ["darwin-arm64", "darwin-x64", "linux-arm64", "windows-x64"] as const;
/** The subpath an organization imports a package's workflows from. */
export const WORKFLOWS_EXPORT = "./workflows";
/** The subpath an organization's `convex.config.ts` imports the package's workflow names from, a module that imports nothing. */
export const WORKFLOW_NAMES_EXPORT = "./workflow-names";

const hookLayer = pipe(OSPlatformImpl.Layer, Layer.provideMerge(BunFileSystem.layer));
const { makeCicdCommand } = makeCicdCommandFactory(hookLayer, { abstraction: PACKAGE_NAME });

function isCrossCompileOnlyTarget(target: string): boolean {
  const trimmed = target.trim();
  return CROSS_COMPILE_ONLY_TARGETS.some((candidate) => candidate === trimmed);
}

/** Validates package.json against jive-abstract-library's schema before planning. */
function* loadManifest() {
  return yield* loadPackageJson(PackageJsonSchema);
}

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
  const maybeCrossCompileTarget = pipe(
    Record.get(currentEnvironment(), BUILD_TARGET_ENV_VAR_NAME),
    Option.map((target) => target.trim()),
    Option.filter(isCrossCompileOnlyTarget),
  );
  if (Option.isSome(maybeCrossCompileTarget)) {
    yield* Effect.logInfo(
      `Skipping workflow export step for cross-compile target ${maybeCrossCompileTarget.value} (dist/base/ is built on base and linux-x64 targets)`,
    );
    return;
  }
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

function* boundaryAuditStep() {
  const packageRoot = yield* packageRootDir;
  const violations = yield* pipe(
    auditWorkflowBoundary({ packageRoot }),
    Effect.provide(BunPath.layer),
    Effect.mapError((error) => `the workflow package boundary audit couldn't run: ${error.message}`),
  );
  if (violations.length > 0) {
    return yield* Effect.fail(formatBoundaryAuditFailure(violations));
  }
}

const delegatingHook = (hook: LibraryHook, description: string) =>
  makeCicdCommand(hook, description, function* () {
    yield* runLibraryHook(hook);
  });

/** The hooks Jive's reusable pipeline calls, by the names `CICD_API.md` gives them. */
export const cicd = {
  "build-plan": makeCicdCommand("build-plan", "validate package.json, then print the CI/CD build plan as jive-abstract-library does", function* () {
    yield* loadManifest();
    yield* runLibraryHook("build-plan");
  }),
  "get-config": makeCicdCommand(
    "get-config",
    "legacy fallback: validate package.json, then print the validated jive config as jive-abstract-library does",
    function* () {
      yield* loadManifest();
      yield* runLibraryHook("get-config");
    },
  ),
  build: makeCicdCommand(
    "build",
    "compile workflows/*.bpmn into src/generated/, build the library with jive-abstract-library, then export the workflows as <package>/workflows and their names as <package>/workflow-names",
    function* () {
      yield* compileStep();
      yield* runLibraryHook("build");
      yield* exportWorkflowsStep();
    },
  ),
  audit: makeCicdCommand(
    "audit",
    "enforce the workflow-to-resource-provider boundary, then type-check, test, lint and format-check the package's code, as jive-abstract-library does",
    function* () {
      yield* boundaryAuditStep();
      yield* runLibraryHook("audit");
    },
  ),
  "deploy-plan": makeCicdCommand(
    "deploy-plan",
    "validate package.json, then print the unified deploy plan (or legacy per-environment deploy decision when JIVE_DEPLOY_ENVIRONMENT is set), as jive-abstract-library decides it",
    function* () {
      yield* loadManifest();
      yield* runLibraryHook("deploy-plan");
    },
  ),
  "upload-artifacts": delegatingHook("upload-artifacts", "jive-abstract-library's upload-artifacts"),
  deploy: delegatingHook("deploy", "publish the workflow package as a library"),
};

/** Compiles the diagrams without building, for a developer to see the generated code and any diagnostics. */
export const compileCommand = makeCicdCommand("compile", "compile workflows/*.bpmn into src/generated/", compileStep);
