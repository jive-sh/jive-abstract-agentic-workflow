import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Record } from "effect";
import { currentEnvironment } from "jive-abstract-library";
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

/**
 * One hook against fakes, whose bodies are shell code: `library` stands in for the installed jive-abstract-library's command,
 * and `path` holds the only commands on PATH. Each call of one is recorded in order, with its folder.
 */
const withHook = async (
  input: {
    readonly args: ReadonlyArray<string>;
    readonly library: string;
    readonly path: Readonly<Record<string, string>>;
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
      env: { PATH: bin, HOME: root, TMPDIR: root },
    });
    check({
      exitCode,
      stdout: stable(stdout),
      stderr: stable(stderr),
      calls: stable(readFileSync(callsFile, "utf8")).trimEnd().split("\n"),
      read: (path) => readFileSync(join(packageDir, path), "utf8"),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const unchanged = () => {};
const packageLine = (repository: string) => `  maybePackage: Option.some({"name":"jive-agentic-workflow-sample","version":"0.1.0"${repository}}),`;

describe("the build hook", () => {
  test("compiles the diagrams, runs jive-abstract-library's build, then exports the workflows and their names", async () => {
    await withHook({ args: ["cicd", "build"], library: BUILDS, path: { git: REMOTE }, change: unchanged }, (hook) => {
      expect({ exitCode: hook.exitCode, stderr: hook.exitCode === 0 ? "" : hook.stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(hook.stdout).toBe("");
      expect(hook.calls).toEqual(["git config --get remote.origin.url in <package>", "jive-library cicd build in <package>"]);
      expect(hook.read("src/generated/sampleWorkflow.ts")).toContain(packageLine(',"repository":"https://github.com/acme/acme-workflows"'));
      expect(hook.read("src/generated/workflow-names.ts")).toContain('export const workflowNames = ["sampleWorkflow"] as const;');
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

  test("stops before jive-abstract-library when a diagram doesn't match the code, writing no files", async () => {
    const misspell = (packageDir: string) => {
      const diagram = join(packageDir, "workflows/sample-workflow.bpmn");
      writeFileSync(diagram, readFileSync(diagram, "utf8").replace('jive:export="greet"', 'jive:export="great"'));
    };
    await withHook({ args: ["cicd", "build"], library: BUILDS, path: { git: REMOTE }, change: misspell }, (hook) => {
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
    },
    {
      name: "has a manifest without a version",
      change: (dir: string) => writeFileSync(join(dir, "package.json"), '{"name":"x"}'),
      says: '✗ the workflow diagrams can\'t be read: Missing key\n  at ["version"]',
    },
    {
      name: "has an index that throws",
      change: (dir: string) => writeFileSync(join(dir, "src/index.ts"), 'throw new Error("broken module");'),
      says: "./src/index.ts:1 (src/index.ts): the package's steps can't be loaded: broken module",
    },
  ])("fails naming the problem when the package $name", async ({ change, says }) => {
    await withHook({ args: ["cicd", "build"], library: BUILDS, path: { git: REMOTE }, change }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stderr).toContain(says);
      expect(hook.calls).toEqual(["git config --get remote.origin.url in <package>"]);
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
    await withHook({ args: ["cicd", "build"], library, path: { git: REMOTE }, change: unchanged }, (hook) => {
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
    await withHook({ args: ["compile"], library: "exit 1", path: { git: remote }, change: unchanged }, (hook) => {
      expect(hook.exitCode).toBe(0);
      expect(hook.read("src/generated/sampleWorkflow.ts")).toContain(packageLine(""));
    });
  });

  /** This used to compile, with the repository left out as if the package had no remote. */
  test("fails when git can't read the remote, saying why, and writes no files", async () => {
    const remote = git({ stdout: "", stderr: "fatal: bad config line 7 in file .git/config\n", exitCode: 128 });
    await withHook({ args: ["compile"], library: "exit 1", path: { git: remote }, change: unchanged }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stderr).toContain(
        "✗ the package's git remote can't be read: git config exited with code 128: fatal: bad config line 7 in file .git/config\n",
      );
      expect(() => hook.read("src/generated/sampleWorkflow.ts")).toThrow("ENOENT");
    });
  });

  test("fails when git isn't installed", async () => {
    await withHook({ args: ["compile"], library: "exit 1", path: {}, change: unchanged }, (hook) => {
      expect(hook.exitCode).toBe(1);
      expect(hook.stderr).toContain("✗ Failed to run git: ");
    });
  });
});

describe("the other hooks", () => {
  test.each(["get-config", "audit", "deploy-plan", "upload-artifacts", "deploy"])(
    "%s is that of the jive-abstract-library installed with this package, with its output and exit code",
    async (name) => {
      await withHook({ args: ["cicd", name], library: 'printf \'{"from":"the library"}\'', path: {}, change: unchanged }, (hook) => {
        expect(hook).toMatchObject({ exitCode: 0, stdout: '{"from":"the library"}', calls: [`jive-library cicd ${name} in <package>`] });
      });
      await withHook({ args: ["cicd", name], library: "exit 7", path: {}, change: unchanged }, (hook) => {
        expect(hook.exitCode).toBe(1);
        expect(hook.stderr).toContain(`✗ jive-library cicd ${name} exited 7`);
      });
    },
  );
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
