import { BunFileSystem } from "@effect/platform-bun";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Effect, Formatter, Option, Record, Schema } from "effect";
import {
  BuildPlan,
  currentEnvironment,
  DeployPlan,
  listCopyablePaths,
  makePackageJsonSchema,
  UnifiedDeployPlan,
  writePackageSchema,
} from "jive-abstract-library";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Runs the CLI from source the way the pipeline does: as its own process, in a copy of the template package that this package
 * and jive-abstract-library are installed for.
 */

// Each test starts one or two processes, which a busy machine can take many seconds to load.
setDefaultTimeout(60_000);

const REPOSITORY = resolve(import.meta.dir, "../..");
const INSTALLED = join(REPOSITORY, "node_modules");
const ABSTRACT = "jive-abstract-agentic-workflow";
const LIBRARY = "jive-abstract-library";

/**
 * Installs the template package in `root`, outside this repository, whose .gitignore and node_modules would otherwise apply
 * to it. Everything is linked but this package, which finds the library from the folder it is in, and the library, which is
 * left to the caller.
 */
const installTemplate = (root: string) => {
  const packageDir = join(root, "package");
  const modules = join(root, "node_modules");
  cpSync(join(REPOSITORY, "src/template"), packageDir, { recursive: true, filter: (path) => !path.endsWith("/generated") });
  mkdirSync(modules);
  for (const name of readdirSync(INSTALLED).filter((each) => each !== ABSTRACT && each !== LIBRARY)) symlinkSync(join(INSTALLED, name), join(modules, name));
  for (const path of ["package.json", "tsconfig.json", "src"]) cpSync(join(REPOSITORY, path), join(modules, ABSTRACT, path), { recursive: true });
  return { packageDir, cli: join(modules, ABSTRACT, "src/entrypoints/jive-agentic-workflow.ts"), libraryDir: join(modules, LIBRARY) };
};

const temporaryFolder = () => realpathSync(mkdtempSync(join(tmpdir(), "jive-agentic-workflow-hook-")));

const run = async (input: { readonly command: ReadonlyArray<string>; readonly cwd: string; readonly env: Readonly<Record<string, string>> }) => {
  const hook = Bun.spawn([...input.command], { cwd: input.cwd, env: input.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([hook.exited, new Response(hook.stdout).text(), new Response(hook.stderr).text()]);
  return { exitCode, stdout, stderr };
};

/** What jive-abstract-library's build leaves in dist/base/package.json, with a field this package knows nothing of. */
const BUILT = { name: "jive-agentic-workflow-sample", version: "0.1.0", exports: { ".": { types: "./src/index.ts" } }, unknown: { kept: [1, "two"] } };

const git = (input: { readonly stdout: string; readonly stderr: string; readonly exitCode: number }) =>
  `printf '%s' '${input.stdout}'\nprintf '%s' '${input.stderr}' >&2\nexit ${input.exitCode}`;
const REMOTE = git({ stdout: "git@github.com:acme/acme-workflows.git\n", stderr: "", exitCode: 0 });
const writesBuild = (text: string) => `/bin/mkdir -p dist/base\nprintf '%s' '${text}' > dist/base/package.json`;
const BUILDS = writesBuild(JSON.stringify(BUILT));

interface HookRun {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly calls: ReadonlyArray<string>;
  readonly read: (path: string) => string;
}

const seedPackageSchema = async (packageDir: string): Promise<void> => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const copyablePaths = yield* listCopyablePaths({ rootDir: packageDir, extraReservedPaths: [] });
      yield* writePackageSchema({ rootDir: packageDir, schema: makePackageJsonSchema({ copyablePaths }) });
    }).pipe(Effect.provide(BunFileSystem.layer)),
  );
};

/**
 * One hook against fakes, whose bodies are shell code: `library` stands in for the installed jive-abstract-library's command,
 * and `path` holds the only commands on PATH. Each call of one is recorded in order, with its folder.
 */
const runHookIn = async (
  input: {
    readonly args: ReadonlyArray<string>;
    readonly library: string;
    readonly path: Readonly<Record<string, string>>;
    readonly env: Readonly<Record<string, string>>;
    readonly seedSchema: boolean;
    readonly change: (packageDir: string) => void;
  },
  check: (hook: HookRun) => void,
) => {
  const root = temporaryFolder();
  const bin = join(root, "bin");
  const callsFile = join(root, "calls");
  const stable = (text: string) => text.replaceAll(join(root, "package"), "<package>").replaceAll(root, "<root>");
  try {
    const { packageDir, cli, libraryDir } = installTemplate(root);
    for (const path of ["package.json", "dist"]) cpSync(join(INSTALLED, LIBRARY, path), join(libraryDir, path), { recursive: true });
    mkdirSync(join(libraryDir, "bin"));
    if (input.seedSchema) await seedPackageSchema(packageDir);
    input.change(packageDir);
    mkdirSync(bin);
    writeFileSync(callsFile, "");
    const fake = (command: string, file: string, body: string) => {
      writeFileSync(file, `#!/bin/sh\necho "${command} $* in $PWD" >> "${callsFile}"\n${body}\n`);
      chmodSync(file, 0o755);
    };
    fake("jive-library", join(libraryDir, "bin/jive-library"), input.library);
    for (const [command, body] of Object.entries(input.path)) fake(command, join(bin, command), body);
    const { exitCode, stdout, stderr } = await run({
      command: [process.execPath, cli, ...input.args],
      cwd: packageDir,
      env: { PATH: bin, HOME: root, TMPDIR: root, ...input.env },
    });
    const rawCalls = stable(readFileSync(callsFile, "utf8")).trimEnd();
    check({
      exitCode,
      stdout: stable(stdout),
      stderr: stable(stderr),
      calls: rawCalls.length === 0 ? [] : rawCalls.split("\n"),
      read: (path) => readFileSync(join(packageDir, path), "utf8"),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const withHook = (
  input: {
    readonly args: ReadonlyArray<string>;
    readonly library: string;
    readonly path: Readonly<Record<string, string>>;
    readonly env: Readonly<Record<string, string>>;
    readonly change: (packageDir: string) => void;
  },
  check: (hook: HookRun) => void,
) => runHookIn({ ...input, seedSchema: false }, check);

const withAuditedHook = (
  input: {
    readonly args: ReadonlyArray<string>;
    readonly library: string;
    readonly path: Readonly<Record<string, string>>;
    readonly env: Readonly<Record<string, string>>;
    readonly change: (packageDir: string) => void;
  },
  check: (hook: HookRun) => void,
) => runHookIn({ ...input, seedSchema: true }, check);

const unchanged = () => {};
const noEnv: Readonly<Record<string, string>> = {};
const packageLine = (repository: string) => `  maybePackage: Option.some({"name":"jive-agentic-workflow-sample","version":"0.1.0"${repository}}),`;

describe("the build hook", () => {
  test("compiles the diagrams, runs jive-abstract-library's build, then exports the workflows and their names", async () => {
    await withHook({ args: ["cicd", "build"], library: BUILDS, path: { git: REMOTE }, env: noEnv, change: unchanged }, (hook) => {
      expect({ exitCode: hook.exitCode, stderr: hook.exitCode === 0 ? "" : hook.stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(hook.stdout).toBe("");
      expect(hook.calls).toEqual(["git config --get remote.origin.url in <package>", "jive-library cicd build in <package>"]);
      expect(hook.read("src/generated/sampleWorkflow.ts")).toContain(packageLine(',"repository":"https://github.com/acme/acme-workflows"'));
      expect(hook.read("src/generated/workflow-names.ts")).toContain('export const workflowNames = ["sampleWorkflow"] as const;');
      expect(hook.read("package.schema.json")).toContain('"$schema"');
      // Exact: this text is published.
      expect(hook.read("dist/base/package.json")).toBe(`{
  "exports": {
    ".": {
      "types": "./src/index.ts"
    },
    "./workflows": "./src/generated/workflows.ts",
    "./workflow-names": "./src/generated/workflow-names.ts"
  },
  "name": "jive-agentic-workflow-sample",
  "version": "0.1.0",
  "unknown": {
    "kept": [
      1,
      "two"
    ]
  }
}
`);
    });
  });

  test.each(["darwin-arm64", "linux-x64", "windows-x64"])("skips editing dist/base/package.json on platform JIVE_BUILD_TARGET=%s", async (target) => {
    await withHook({ args: ["cicd", "build"], library: "exit 0", path: { git: REMOTE }, env: { JIVE_BUILD_TARGET: target }, change: unchanged }, (hook) => {
      expect({ exitCode: hook.exitCode, stderr: hook.exitCode === 0 ? "" : hook.stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(hook.stdout).toBe("");
      expect(hook.calls).toEqual(["git config --get remote.origin.url in <package>", "jive-library cicd build in <package>"]);
      expect(hook.stderr).toContain(`Skipping workflow export step for platform target ${target}`);
    });
  });

  test("stops before jive-abstract-library when a diagram doesn't match the code, writing no files", async () => {
    const misspell = (packageDir: string) => {
      const diagram = join(packageDir, "workflows/sample-workflow.bpmn");
      writeFileSync(diagram, readFileSync(diagram, "utf8").replace('jive:export="greet"', 'jive:export="great"'));
    };
    await withHook({ args: ["cicd", "build"], library: BUILDS, path: { git: REMOTE }, env: noEnv, change: misspell }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stderr).toContain(
        "✗ the workflow diagrams don't match the package's code:\nworkflows/sample-workflow.bpmn:13 (greet): ./src/index.ts exports nothing named great, and no diagram in this package defines a workflow by that name\n",
      );
      expect(hook.calls).toEqual(["git config --get remote.origin.url in <package>"]);
      expect(() => hook.read("src/generated/workflows.ts")).toThrow("ENOENT");
    });
  });

  test.each([
    {
      name: "has no diagrams folder",
      change: (dir: string) => rmSync(join(dir, "workflows"), { recursive: true }),
      says: "✗ the workflow diagrams can't be read: ",
      calls: ["git config --get remote.origin.url in <package>"],
    },
    {
      name: "has a manifest without a version",
      change: (dir: string) => writeFileSync(join(dir, "package.json"), '{"name":"x"}'),
      says: "✗ package.json does not match the abstract's schema:",
      calls: [],
    },
    {
      name: "has an index that throws",
      change: (dir: string) => writeFileSync(join(dir, "src/index.ts"), 'throw new Error("broken module");'),
      says: "./src/index.ts:1 (src/index.ts): the package's steps can't be loaded: broken module",
      calls: ["git config --get remote.origin.url in <package>"],
    },
  ])("fails naming the problem when the package $name", async ({ change, says, calls }) => {
    await withHook({ args: ["cicd", "build"], library: BUILDS, path: { git: REMOTE }, env: noEnv, change }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stderr).toContain(says);
      expect(hook.calls).toEqual(calls);
    });
  });

  test.each([
    { name: "jive-abstract-library's build fails", library: "exit 3", says: "✗ jive-library cicd build exited 3" },
    { name: "the built manifest isn't there", library: "exit 0", says: "✗ dist/base/package.json can't be read: " },
    {
      name: "the built manifest has no exports",
      library: writesBuild('{"name":"x"}'),
      says: '✗ dist/base/package.json can\'t be read: Missing key\n  at ["exports"]',
    },
  ])("fails when $name", async ({ library, says }) => {
    await withHook({ args: ["cicd", "build"], library, path: { git: REMOTE }, env: noEnv, change: unchanged }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stderr).toContain(says);
    });
  });
});

describe("the repository a compiled definition names", () => {
  test.each([
    { name: "a package without a git remote, where git exits 1", remote: git({ stdout: "", stderr: "", exitCode: 1 }) },
    { name: "a git remote set to nothing", remote: git({ stdout: "\n", stderr: "", exitCode: 0 }) },
    { name: "a remote on another host", remote: git({ stdout: "https://gitlab.com/acme/acme-workflows.git\n", stderr: "", exitCode: 0 }) },
  ])("is left out for $name", async ({ remote }) => {
    await withHook({ args: ["compile"], library: "exit 1", path: { git: remote }, env: noEnv, change: unchanged }, (hook) => {
      expect(hook.exitCode).toBe(0);
      expect(hook.read("src/generated/sampleWorkflow.ts")).toContain(packageLine(""));
    });
  });

  /** This used to compile, with the repository left out as if the package had no remote. */
  test("fails when git can't read the remote, saying why, and writes no files", async () => {
    const remote = git({ stdout: "", stderr: "fatal: bad config line 7 in file .git/config\n", exitCode: 128 });
    await withHook({ args: ["compile"], library: "exit 1", path: { git: remote }, env: noEnv, change: unchanged }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stderr).toContain(
        "✗ the package's git remote can't be read: git config exited with code 128: fatal: bad config line 7 in file .git/config\n",
      );
      expect(() => hook.read("src/generated/sampleWorkflow.ts")).toThrow("ENOENT");
    });
  });

  test("fails when git isn't installed", async () => {
    await withHook({ args: ["compile"], library: "exit 1", path: {}, env: noEnv, change: unchanged }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stderr).toContain("✗ Failed to run git: ");
    });
  });
});

describe("the other hooks", () => {
  test.each(["build-plan", "get-config", "deploy-plan", "upload-artifacts", "deploy"])(
    "%s is that of the jive-abstract-library installed with this package, with its output and exit code",
    async (name) => {
      await withHook({ args: ["cicd", name], library: 'printf \'{"from":"the library"}\'', path: {}, env: noEnv, change: unchanged }, (hook) => {
        expect(hook).toMatchObject({ exitCode: 0, stdout: '{"from":"the library"}', calls: [`jive-library cicd ${name} in <package>`] });
      });
      await withHook({ args: ["cicd", name], library: "exit 7", path: {}, env: noEnv, change: unchanged }, (hook) => {
        expect(hook.exitCode).toBe(1);
        expect(hook.stderr).toContain(`✗ jive-library cicd ${name} exited 7`);
      });
    },
  );

  test.each(["build-plan", "get-config", "audit", "deploy-plan"])("%s validates package.json before running jive-abstract-library", async (name) => {
    const invalidManifest = (dir: string) => writeFileSync(join(dir, "package.json"), '{"name":"broken","version":"0.1.0"}');
    await withHook({ args: ["cicd", name], library: "printf '{\"ok\":true}'", path: {}, env: noEnv, change: invalidManifest }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stdout).toBe("");
      expect(hook.stderr).toContain("✗ package.json does not match the abstract's schema:");
      expect(hook.calls).toEqual([]);
    });
  });

  test("audit delegates to jive-abstract-library once package.schema.json is present, propagating output, exit code, and --all", async () => {
    await withAuditedHook({ args: ["cicd", "audit"], library: 'printf \'{"from":"the library"}\'', path: {}, env: noEnv, change: unchanged }, (hook) => {
      expect(hook).toMatchObject({ exitCode: 0, stdout: '{"from":"the library"}', calls: ["jive-library cicd audit in <package>"] });
    });
    await withAuditedHook({ args: ["cicd", "audit"], library: "exit 7", path: {}, env: noEnv, change: unchanged }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stderr).toContain("✗ jive-library cicd audit exited 7");
    });
    await withAuditedHook(
      { args: ["cicd", "audit", "--all"], library: 'printf "JIVE_AUDIT_FULL=%s\\n" "$JIVE_AUDIT_FULL" >&2', path: {}, env: noEnv, change: unchanged },
      (hook) => {
        expect(hook.exitCode).toBe(0);
        expect(hook.stderr).toContain("JIVE_AUDIT_FULL=1");
      },
    );
  });

  test("audit fails before running jive-abstract-library when package.schema.json is missing or stale", async () => {
    await withHook({ args: ["cicd", "audit"], library: "printf '{\"ok\":true}'", path: {}, env: noEnv, change: unchanged }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stdout).toBe("");
      expect(hook.stderr).toContain("package.schema.json is missing");
      expect(hook.calls).toEqual([]);
    });

    await withAuditedHook(
      {
        args: ["cicd", "audit"],
        library: "printf '{\"ok\":true}'",
        path: {},
        env: noEnv,
        change: (dir) => writeFileSync(join(dir, "package.schema.json"), "{}\n"),
      },
      (hook) => {
        expect(hook.exitCode).toBe(1);
        expect(hook.stdout).toBe("");
        expect(hook.stderr).toContain("package.schema.json is out of date");
        expect(hook.calls).toEqual([]);
      },
    );
  });

  test.each([
    {
      name: "package.json depends on jive-connector-github",
      change: (dir: string) => {
        const manifestPath = join(dir, "package.json");
        const manifest = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))(readFileSync(manifestPath, "utf8"));
        writeFileSync(manifestPath, `${Formatter.formatJson({ ...manifest, dependencies: { "jive-connector-github": "1.0.0" } }, { space: 2 })}\n`);
      },
      says: 'package.json:dependencies["jive-connector-github"] [manifest-dependency]',
    },
    {
      name: "src/ imports jive-connector-github",
      change: (dir: string) => writeFileSync(join(dir, "src/bad-import.ts"), 'import { github } from "jive-connector-github";\nexport const x = github;\n'),
      says: 'src/bad-import.ts:1 [source-import]: forbidden connector package import "jive-connector-github"',
    },
    {
      name: "src/ hardcodes a connector connection ID",
      change: (dir: string) => writeFileSync(join(dir, "src/bad-conn.ts"), 'export const conn = "github:jd7abc123def456";\n'),
      says: 'src/bad-conn.ts:1 [hardcoded-connection-id]: hardcoded connector connection ID "github:jd7abc123def456"',
    },
    {
      name: "src/ hardcodes an org-specific bot login",
      change: (dir: string) => writeFileSync(join(dir, "src/bad-bot.ts"), 'export const authors = ["renovate[bot]", "jive-sh[bot]"];\n'),
      says: 'src/bad-bot.ts:1 [hardcoded-org-identity]: hardcoded org-specific bot identity "jive-sh[bot]"',
    },
  ])("audit reports boundary violation when $name", async ({ change, says }) => {
    await withAuditedHook({ args: ["cicd", "audit"], library: "printf '{\"ok\":true}'", path: {}, env: noEnv, change }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stderr).toContain(says);
      expect(hook.stderr).toContain("Workflow packages must depend on `jive-resource-provider-*` abstractions");
      expect(hook.calls).toEqual(["jive-library cicd audit in <package>"]);
    });
  });

  test("audit ignores fixture identities inside *.test.ts files", async () => {
    const addTestFixture = (dir: string) =>
      writeFileSync(
        join(dir, "src/fixture.test.ts"),
        'export const fixture = { bot: "jive-sh[bot]", clanker: "clanker-jive[bot]", conn: "github:jd7abc123def456" };\n',
      );
    await withAuditedHook({ args: ["cicd", "audit"], library: 'printf \'{"from":"the library"}\'', path: {}, env: noEnv, change: addTestFixture }, (hook) => {
      expect(hook).toMatchObject({ exitCode: 0, stdout: '{"from":"the library"}', calls: ["jive-library cicd audit in <package>"] });
    });
  });
});

const decodeBuildPlan = Schema.decodeUnknownSync(Schema.fromJsonString(BuildPlan), { onExcessProperty: "error" });
const decodeUnifiedDeployPlan = Schema.decodeUnknownSync(Schema.fromJsonString(UnifiedDeployPlan), { onExcessProperty: "error" });
const decodeLegacyDeployPlan = Schema.decodeUnknownSync(Schema.fromJsonString(DeployPlan), { onExcessProperty: "error" });

const pipelineContext = (input: {
  readonly sourceBranch: string;
  readonly event: { readonly type: "COMMIT" } | { readonly type: "PULL_REQUEST"; readonly id: string; readonly destinationBranch: string };
}) =>
  JSON.stringify({
    provider: "Github",
    repository: { owner: "acme", name: "jive-agentic-workflow-sample" },
    sourceBranch: input.sourceBranch,
    sourceCommitSha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
    event: input.event,
  });

const LEGACY_CICD = {
  deploy: { verb: "Publish Tag", branches: { main: ["latest"] }, previews: false, sequentially: true },
  runsOnPullRequests: true,
  runsOn: "ubuntu-latest",
  requiredSecrets: ["NPM_TOKEN"],
};

const withRealLibrary = async (
  input: {
    readonly args: ReadonlyArray<string>;
    readonly env: Readonly<Record<string, string>>;
    readonly fakeBunx: Option.Option<string>;
    readonly change: (packageDir: string) => void;
  },
  check: (result: { readonly exitCode: number; readonly stdout: string; readonly stderr: string }) => void,
) => {
  const root = temporaryFolder();
  const basePath = Option.getOrElse(Record.get(currentEnvironment(), "PATH"), () => "");
  try {
    const { packageDir, cli, libraryDir } = installTemplate(root);
    symlinkSync(join(INSTALLED, LIBRARY), libraryDir);
    input.change(packageDir);
    const binDir = join(root, "fake-bin");
    const pathValue = Option.match(input.fakeBunx, {
      onNone: () => basePath,
      onSome: (body) => {
        mkdirSync(binDir);
        const bunxPath = join(binDir, "bunx");
        writeFileSync(bunxPath, `#!/bin/sh\n${body}\n`);
        chmodSync(bunxPath, 0o755);
        return `${binDir}:${basePath}`;
      },
    });
    const result = await run({
      command: [process.execPath, cli, ...input.args],
      cwd: packageDir,
      env: { PATH: pathValue, HOME: root, TMPDIR: root, ...input.env },
    });
    check(result);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const seedBuiltBase = (packageDir: string) => {
  mkdirSync(join(packageDir, "dist/base"), { recursive: true });
  writeFileSync(join(packageDir, "dist/base/package.json"), JSON.stringify({ name: "jive-agentic-workflow-sample", version: "0.1.0-local" }));
};

const toLegacyManifest = (packageDir: string) => {
  const manifestPath = join(packageDir, "package.json");
  const manifest = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.StructWithRest(
        Schema.Struct({
          scripts: Schema.Record(Schema.String, Schema.String),
          jive: Schema.Struct({ library: Schema.Unknown }),
        }),
        [Schema.Record(Schema.String, Schema.Unknown)],
      ),
    ),
  )(readFileSync(manifestPath, "utf8"));
  const scripts = {
    ...Record.remove(manifest.scripts, "jive:cicd:build:plan"),
    "jive:cicd:get-config": "jive-agentic-workflow cicd get-config",
  };
  const legacy = { ...manifest, scripts, jive: { cicd: LEGACY_CICD, library: manifest.jive.library } };
  writeFileSync(manifestPath, `${Formatter.formatJson(legacy, { space: 2 })}\n`);
};

describe("build-plan, unified deploy-plan and legacy fallback against jive-abstract-library", () => {
  test("build-plan emits a strict BuildPlan for the migrated template package", async () => {
    await withRealLibrary({ args: ["cicd", "build-plan"], env: noEnv, fakeBunx: Option.none(), change: unchanged }, (result) => {
      expect({ exitCode: result.exitCode, stderr: result.exitCode === 0 ? "" : result.stderr }).toEqual({ exitCode: 0, stderr: "" });
      const plan = decodeBuildPlan(result.stdout.trim());
      expect(plan).toEqual({
        tasks: [{ id: "base", runsOn: "ubuntu-latest", requiredSecrets: [] }],
        ordering: "parallel",
        assemble: { runsOn: "ubuntu-latest", requiredSecrets: [] },
      });
    });
  });

  test("unified deploy-plan emits a strict UnifiedDeployPlan publishing latest on main when unpublished", async () => {
    await withRealLibrary(
      {
        args: ["cicd", "deploy-plan"],
        env: { JIVE_PIPELINE_CONTEXT: pipelineContext({ sourceBranch: "main", event: { type: "COMMIT" } }) },
        fakeBunx: Option.some('printf "npm error code E404\\n" >&2\nexit 1'),
        change: seedBuiltBase,
      },
      (result) => {
        expect({ exitCode: result.exitCode, stderr: result.exitCode === 0 ? "" : result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const plan = decodeUnifiedDeployPlan(result.stdout.trim());
        expect(plan).toEqual({
          tasks: [
            {
              name: "Publish Tag latest",
              environment: "latest",
              url: "https://www.npmjs.com/package/jive-agentic-workflow-sample/v/0.1.0",
              runsOn: "ubuntu-latest",
              requiredSecrets: ["NPM_TOKEN"],
            },
          ],
          ordering: "sequential",
        });
      },
    );
  });

  test("unified deploy-plan emits an empty UnifiedDeployPlan when already published on main or on non-main branches", async () => {
    await withRealLibrary(
      {
        args: ["cicd", "deploy-plan"],
        env: { JIVE_PIPELINE_CONTEXT: pipelineContext({ sourceBranch: "main", event: { type: "COMMIT" } }) },
        fakeBunx: Option.some("printf '\"0.1.0\"\\n'"),
        change: seedBuiltBase,
      },
      (result) => {
        expect({ exitCode: result.exitCode, stderr: result.exitCode === 0 ? "" : result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        expect(decodeUnifiedDeployPlan(result.stdout.trim())).toEqual({ tasks: [], ordering: "sequential" });
      },
    );

    await withRealLibrary(
      {
        args: ["cicd", "deploy-plan"],
        env: { JIVE_PIPELINE_CONTEXT: pipelineContext({ sourceBranch: "verify/build-plan-aot", event: { type: "COMMIT" } }) },
        fakeBunx: Option.none(),
        change: unchanged,
      },
      (result) => {
        expect({ exitCode: result.exitCode, stderr: result.exitCode === 0 ? "" : result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        expect(decodeUnifiedDeployPlan(result.stdout.trim())).toEqual({ tasks: [], ordering: "sequential" });
      },
    );
  });

  test("legacy deploy-plan fallback emits a strict DeployPlan when JIVE_DEPLOY_ENVIRONMENT is set", async () => {
    const env = {
      JIVE_PIPELINE_CONTEXT: pipelineContext({ sourceBranch: "main", event: { type: "COMMIT" } }),
      JIVE_DEPLOY_ENVIRONMENT: "latest",
    };
    await withRealLibrary(
      {
        args: ["cicd", "deploy-plan"],
        env,
        fakeBunx: Option.some('printf "npm error code E404\\n" >&2\nexit 1'),
        change: seedBuiltBase,
      },
      (result) => {
        expect({ exitCode: result.exitCode, stderr: result.exitCode === 0 ? "" : result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        expect(decodeLegacyDeployPlan(result.stdout.trim())).toEqual({
          deploy: true,
          url: "https://www.npmjs.com/package/jive-agentic-workflow-sample/v/0.1.0",
        });
      },
    );

    await withRealLibrary(
      {
        args: ["cicd", "deploy-plan"],
        env,
        fakeBunx: Option.some("printf '\"0.1.0\"\\n'"),
        change: seedBuiltBase,
      },
      (result) => {
        expect({ exitCode: result.exitCode, stderr: result.exitCode === 0 ? "" : result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        expect(decodeLegacyDeployPlan(result.stdout.trim())).toEqual({ deploy: false });
      },
    );
  });

  test("legacy get-config fallback works on unmigrated manifests and rejects migrated manifests without jive.cicd", async () => {
    await withRealLibrary({ args: ["cicd", "get-config"], env: noEnv, fakeBunx: Option.none(), change: toLegacyManifest }, (result) => {
      expect({ exitCode: result.exitCode, stderr: result.exitCode === 0 ? "" : result.stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(JSON.parse(result.stdout.trim())).toEqual({
        cicd: LEGACY_CICD,
        library: { copy: ["README.md"] },
      });
    });

    await withRealLibrary({ args: ["cicd", "get-config"], env: noEnv, fakeBunx: Option.none(), change: unchanged }, (result) => {
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("jive.cicd is missing from package.json");
    });
  });

  test("strict plan decoders reject excess properties", () => {
    expect(() =>
      decodeBuildPlan(
        JSON.stringify({
          tasks: [{ id: "base", runsOn: "ubuntu-latest", requiredSecrets: [] }],
          ordering: "parallel",
          assemble: { runsOn: "ubuntu-latest", requiredSecrets: [] },
          extra: true,
        }),
      ),
    ).toThrow();
    expect(() => decodeUnifiedDeployPlan(JSON.stringify({ tasks: [], ordering: "sequential", extra: true }))).toThrow();
  });
});

describe("the audit of a package made from the template", () => {
  // Both audits start a type check, a test run and the linter, on a machine that may be running other builds.
  setDefaultTimeout(300_000);
  const root = temporaryFolder();
  const { packageDir, cli, libraryDir } = installTemplate(root);
  symlinkSync(join(INSTALLED, LIBRARY), libraryDir);
  const env = { ...Record.filter(currentEnvironment(), (_, name) => name === "PATH"), HOME: root, TMPDIR: root };
  const hook = (...args: ReadonlyArray<string>) => run({ command: [process.execPath, cli, ...args], cwd: packageDir, env });

  beforeAll(async () => {
    expect((await run({ command: ["git", "init", "--quiet", "."], cwd: packageDir, env })).exitCode).toBe(0);
    const { exitCode, stderr } = await hook("compile");
    expect({ exitCode, stderr: exitCode === 0 ? "" : stderr }).toEqual({ exitCode: 0, stderr: "" });
    await seedPackageSchema(packageDir);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("passes, its generated files type-checked", async () => {
    const { exitCode, stdout, stderr } = await hook("cicd", "audit");
    expect({ exitCode, output: exitCode === 0 ? "" : stdout + stderr }).toEqual({ exitCode: 0, output: "" });
    expect(stderr).toContain("--noEmit -p tsconfig.json");
    expect(stderr).toContain("\n 1 pass\n 0 fail\n");
  });

  test("fails on a type error in a generated file, a null, an Option not named maybe and an unformatted file", async () => {
    writeFileSync(join(packageDir, "src/generated/workflow-names.ts"), "export const workflowNames: number = '';\n");
    writeFileSync(join(packageDir, "src/absent.ts"), "export const absent = null;\n");
    writeFileSync(join(packageDir, "src/unnamed.ts"), 'import { Option } from "effect";\n\nexport const age = Option.some(41);\n');
    writeFileSync(join(packageDir, "src/unformatted.ts"), "export const spaced   =   1\n");
    const { exitCode, stdout, stderr } = await hook("cicd", "audit");
    const output = stdout + stderr;
    expect(exitCode).toBe(1);
    expect(output).toContain("src/generated/workflow-names.ts(1,14): error TS2322");
    expect(output).toContain("src/absent.ts:1:23");
    expect(output).toContain("src/unnamed.ts:3:14");
    expect(output).toContain("\nsrc/unformatted.ts\n");
    // The linter and the formatter leave out what .gitignore lists.
    expect(output).not.toMatch(/src\/generated\/workflow-names\.ts(?::|\n)/);
  });
});
