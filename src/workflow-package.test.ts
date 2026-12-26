import { expect, test } from "bun:test";
import { Option, Schema } from "effect";
import { emitWorkflowDefinition } from "./emit-workflow-definition";
import { WorkflowManifest, workflowPackageOf } from "./workflow-package";

/** The `maybePackage` line of a definition compiled from a package with this package.json, built in a repository with this remote. */
const packageLineOf = (input: { readonly manifest: object; readonly maybeGitRemoteUrl: Option.Option<string> }) => {
  const manifest = Schema.decodeSync(WorkflowManifest)(JSON.stringify({ version: "1.2.3", name: "acme", ...input.manifest }));
  const { contents } = emitWorkflowDefinition({
    graph: {
      title: Option.none(),
      description: Option.none(),
      source: "w.bpmn",
      workflow: { exportName: "w", modulePath: "./src/w.ts" },
      endStates: [],
      events: [],
      steps: [],
      lines: [],
    },
    indexModulePath: "./src/index.ts",
    maybeSourcePackage: Option.some(workflowPackageOf({ manifest, maybeGitRemoteUrl: input.maybeGitRemoteUrl })),
  });
  return contents.split("\n").filter((line) => line.startsWith("  maybePackage:"));
};

const ACME = `  maybePackage: Option.some({"name":"acme","version":"1.2.3","repository":"https://github.com/acme/flows"}),`;
const NO_REPOSITORY = `  maybePackage: Option.some({"name":"acme","version":"1.2.3"}),`;

test.each([
  { url: "git+https://github.com/acme/flows.git", line: ACME },
  { url: "https://github.com/acme/flows", line: ACME },
  { url: "https://github.com/acme/flows/", line: ACME },
  { url: "git+ssh://git@github.com/acme/flows.git", line: ACME },
  { url: "ssh://git@github.com/acme/flows.git", line: ACME },
  { url: "git@github.com:acme/flows.git", line: ACME },
  { url: "github:acme/flows", line: ACME },
  { url: "acme/flows", line: NO_REPOSITORY },
  { url: "https://gitlab.com/acme/flows.git", line: NO_REPOSITORY },
  { url: "https://github.com/acme", line: NO_REPOSITORY },
  { url: "", line: NO_REPOSITORY },
])("a definition compiled from the repository $url", ({ url, line }) => {
  const fromManifest = { maybeGitRemoteUrl: Option.none() };
  expect(packageLineOf({ manifest: { repository: url }, ...fromManifest })).toEqual([line]);
  expect(packageLineOf({ manifest: { repository: { type: "git", url } }, ...fromManifest })).toEqual([line]);
  expect(packageLineOf({ manifest: {}, maybeGitRemoteUrl: Option.some(url) })).toEqual([line]);
});

test("a package with neither a repository nor a git remote names none", () => {
  expect(packageLineOf({ manifest: {}, maybeGitRemoteUrl: Option.none() })).toEqual([NO_REPOSITORY]);
});

test("a repository the manifest names on another host is not replaced by the git remote", () => {
  expect(packageLineOf({ manifest: { repository: "https://gitlab.com/acme/flows" }, maybeGitRemoteUrl: Option.some("https://github.com/acme/flows") })).toEqual(
    [NO_REPOSITORY],
  );
});
