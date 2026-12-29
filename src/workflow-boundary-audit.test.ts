import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { describe, expect, test } from "bun:test";
import { Effect, Formatter, Layer, pipe } from "effect";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  auditBpmnFile,
  auditManifestDependencies,
  auditSourceFile,
  auditWorkflowBoundary,
  formatBoundaryAuditFailure,
  formatBoundaryViolation,
  WORKFLOW_BOUNDARY_RULE,
} from "./workflow-boundary-audit";

const fsLayer = Layer.merge(BunFileSystem.layer, BunPath.layer);

const withTempPackage = async (files: Readonly<Record<string, string>>, check: (packageRoot: string) => Promise<void>): Promise<void> => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "jive-wf-boundary-")));
  try {
    for (const [relativePath, content] of Object.entries(files)) {
      const fullPath = join(root, relativePath);
      mkdirSync(join(fullPath, ".."), { recursive: true });
      writeFileSync(fullPath, content);
    }
    await check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const VALID_MANIFEST = Formatter.formatJson(
  {
    name: "jive-agentic-workflow-example",
    version: "0.1.0",
    dependencies: {
      "jive-resource-provider-git-host": "0.4.0",
      "jive-resource-provider-classifier": "0.2.1",
      "jive-resource-provider-organization": "0.1.0",
    },
    peerDependencies: {
      "@jive-sh/workflow-platform": "^5.8.0",
      effect: "^4.1.7",
    },
    devDependencies: {
      "@jive-sh/workflow-platform": "5.8.0",
      "jive-abstract-agentic-workflow": "0.15.0",
      "jive-resource-provider-agentic": "0.1.0",
      typescript: "^5.9.3",
    },
  },
  { space: 2 },
);

const VALID_BPMN = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Comments may mention github:jd7abc123 or jive-sh[bot] without failing -->
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
                  xmlns:jive="https://jive.sh/schema/workflow/1"
                  targetNamespace="https://jive.sh/workflows">
  <bpmn:process id="example" isExecutable="true" jive:export="example" jive:module="./src/index.ts" />
</bpmn:definitions>
`;

describe("Rule 1: manifest dependency boundary", () => {
  test("allows resource providers, workflow-platform, and jive-abstract-agentic-workflow", async () => {
    const violations = await Effect.runPromise(auditManifestDependencies(VALID_MANIFEST));
    expect(violations).toEqual([]);
  });

  test.each([
    { section: "dependencies", pkg: "jive-connector-github", version: "1.0.0" },
    { section: "devDependencies", pkg: "jive-connector-github", version: "1.0.0" },
    { section: "peerDependencies", pkg: "@jive-sh/jive-connector-digitalocean", version: "^1.0.0" },
    { section: "optionalDependencies", pkg: "jive-abstract-connector", version: "0.5.0" },
    { section: "dependencies", pkg: "jive-abstract-organization", version: "0.24.0" },
    { section: "devDependencies", pkg: "acme-organization", version: "1.0.0" },
    { section: "dependencies", pkg: "@jive-sh/jive-organization", version: "1.0.0" },
  ])("forbids $pkg in $section", async ({ section, pkg, version }) => {
    const manifest = JSON.stringify({ name: "wf", version: "0.1.0", [section]: { [pkg]: version } });
    const violations = await Effect.runPromise(auditManifestDependencies(manifest));
    expect(violations).toEqual([
      expect.objectContaining({
        rule: "manifest-dependency",
        file: "package.json",
        location: `${section}["${pkg}"]`,
        value: pkg,
      }),
    ]);
    expect(violations.map(formatBoundaryViolation)).toEqual([expect.stringContaining(WORKFLOW_BOUNDARY_RULE)]);
  });

  test("forbids npm-aliased connector dependencies", async () => {
    const manifest = JSON.stringify({
      name: "wf",
      version: "0.1.0",
      dependencies: {
        gh: "npm:jive-connector-github@1.2.3",
        scoped: "npm:@jive-sh/jive-connector-slack@2.0.0",
      },
    });
    const violations = await Effect.runPromise(auditManifestDependencies(manifest));
    expect(violations.map((v) => ({ location: v.location, value: v.value }))).toEqual([
      { location: 'dependencies["gh"]', value: "npm:jive-connector-github@1.2.3" },
      { location: 'dependencies["scoped"]', value: "npm:@jive-sh/jive-connector-slack@2.0.0" },
    ]);
  });
});

describe("Rule 2: source import boundary", () => {
  test("allows resource provider, workflow-platform, and relative imports", () => {
    const source = `
import { Workflow } from "@jive-sh/workflow-platform";
import { gitHostClient } from "jive-resource-provider-git-host";
import { classifierClient } from "jive-resource-provider-classifier/client/index.ts";
import { helper } from "./helper";
export { Workflow };
`;
    expect(auditSourceFile({ file: "src/index.ts", source })).toEqual([]);
  });

  test("forbids static import, re-export, dynamic import(), require(), and type import() of connectors or orgs", () => {
    const source = [
      'import { github } from "jive-connector-github";',
      'import type { Client } from "@jive-sh/jive-connector-slack/client";',
      'export { connect } from "jive-abstract-connector";',
      'export * from "jive-abstract-organization";',
      'const mod = import("jive-connector-digitalocean");',
      'const req = require("jive-connector-linear/v1");',
      'type Conn = import("jive-connector-github").Connection;',
    ].join("\n");

    const violations = auditSourceFile({ file: "src/steps/sync.ts", source });
    expect(violations.map((v) => ({ rule: v.rule, location: v.location, value: v.value }))).toEqual([
      { rule: "source-import", location: "1", value: "jive-connector-github" },
      { rule: "source-import", location: "2", value: "@jive-sh/jive-connector-slack/client" },
      { rule: "source-import", location: "3", value: "jive-abstract-connector" },
      { rule: "source-import", location: "4", value: "jive-abstract-organization" },
      { rule: "source-import", location: "5", value: "jive-connector-digitalocean" },
      { rule: "source-import", location: "6", value: "jive-connector-linear/v1" },
      { rule: "source-import", location: "7", value: "jive-connector-github" },
    ]);
  });
});

describe("Rule 3: hardcoded connection IDs and org-specific identities", () => {
  test("flags hardcoded connection IDs, org bots, org repos, and connector package literals in executable code", () => {
    const source = [
      'export const conn1 = "github:jd7abc123def456";',
      'export const conn2 = "github.jd7xyz987654";',
      'export const conn3 = "computeDigitalOcean:prod-worker";',
      "export const conn4 = `computeDigitalOcean:${123}`;",
      'export const bots = ["renovate[bot]", "jive-sh[bot]", "clanker-jive[bot]"];',
      'export const repoUrl = "https://github.com/jive-sh/jive-skills";',
      'export const repoSlug = "jive-sh/chaine";',
      "export const dynamicRepo = `https://github.com/jive-sh/${'repo'}`;",
      'export const pkgName = "jive-connector-github";',
    ].join("\n");

    const violations = auditSourceFile({ file: "src/task.ts", source });
    expect(violations.map((v) => ({ rule: v.rule, location: v.location, value: v.value }))).toEqual([
      { rule: "hardcoded-connection-id", location: "1", value: "github:jd7abc123def456" },
      { rule: "hardcoded-connection-id", location: "2", value: "github.jd7xyz987654" },
      { rule: "hardcoded-connection-id", location: "3", value: "computeDigitalOcean:prod-worker" },
      { rule: "hardcoded-connection-id", location: "4", value: "computeDigitalOcean:" },
      { rule: "hardcoded-org-identity", location: "5", value: "jive-sh[bot]" },
      { rule: "hardcoded-org-identity", location: "5", value: "clanker-jive[bot]" },
      { rule: "hardcoded-org-identity", location: "6", value: "github.com/jive-sh/jive-skills" },
      { rule: "hardcoded-org-identity", location: "7", value: "jive-sh/chaine" },
      { rule: "hardcoded-org-identity", location: "8", value: "github.com/jive-sh/" },
      { rule: "hardcoded-org-identity", location: "9", value: "jive-connector-github" },
    ]);
  });

  test("ignores comments, scoped @jive-sh/workflow-platform strings, generic bots, and platform identifiers", () => {
    const source = `
// Organizations bind github:jd7abc123def456, jive-sh[bot], clanker-jive[bot], and jive-sh/chaine.
/**
 * Example: https://github.com/jive-sh/jive-skills or jive-connector-github
 */
export const AGENT = "clanker";
export const ALLOWED = ["renovate[bot]", "renovate"];
export const PLATFORM_PKG = "@jive-sh/workflow-platform@5.8.0";
export const WORKER_FN = "workers:resourceCall";
export const STEP_REF = "step:judge";
export const REPLY_KEY = "reply:comment-1";
`;
    expect(auditSourceFile({ file: "src/rules.ts", source })).toEqual([]);
  });

  test("audits BPMN diagrams while ignoring XML comments and preserving line numbers", () => {
    const bpmn = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<!-- multiline XML comment",
      "     mentions github:jd7abc123def456 and jive-sh[bot]",
      "-->",
      '<bpmn:definitions xmlns:jive="https://jive.sh/schema/workflow/1" targetNamespace="https://jive.sh/workflows">',
      '  <bpmn:process id="wf" name="Sync github:jd7abc123def456">',
      "    <bpmn:documentation>Handled by clanker-jive[bot] on jive-sh/skills</bpmn:documentation>",
      "  </bpmn:process>",
      "</bpmn:definitions>",
    ].join("\n");

    const violations = auditBpmnFile({ file: "workflows/sync.bpmn", source: bpmn });
    expect(violations.map((v) => ({ rule: v.rule, location: v.location, value: v.value }))).toEqual([
      { rule: "hardcoded-connection-id", location: "6", value: "github:jd7abc123def456" },
      { rule: "hardcoded-org-identity", location: "7", value: "clanker-jive[bot]" },
      { rule: "hardcoded-org-identity", location: "7", value: "jive-sh/skills" },
    ]);
  });
});

describe("auditWorkflowBoundary package traversal", () => {
  test("passes on a valid workflow package and ignores *.test.ts, *.test-d.ts, and src/generated/**", async () => {
    await withTempPackage(
      {
        "package.json": VALID_MANIFEST,
        "workflows/example.bpmn": VALID_BPMN,
        "src/index.ts": 'import { gitHostClient } from "jive-resource-provider-git-host";\nexport const client = gitHostClient;\n',
        "src/index.test.ts":
          'import { describe } from "bun:test";\nexport const fixture = { bot: "jive-sh[bot]", clanker: "clanker-jive[bot]", conn: "github:jd7abc123def456", repo: "jive-sh/chaine" };\n',
        "src/types.test-d.ts": 'import type { Foo } from "jive-connector-github";\nexport type T = Foo;\n',
        "src/generated/example.ts": 'export const repository = "https://github.com/jive-sh/jive-agentic-workflow-example";\n',
      },
      async (packageRoot) => {
        const violations = await Effect.runPromise(pipe(auditWorkflowBoundary({ packageRoot }), Effect.provide(fsLayer)));
        expect(violations).toEqual([]);
      },
    );
  });

  test("reports all boundary violations across package.json, src/, and workflows/", async () => {
    await withTempPackage(
      {
        "package.json": JSON.stringify({
          name: "jive-agentic-workflow-bad",
          version: "0.1.0",
          devDependencies: { "jive-connector-github": "1.0.0" },
        }),
        "src/index.ts": [
          'import { gh } from "jive-connector-github";',
          'export const conn = "github:jd7abc123def456";',
          'export const bot = "jive-sh[bot]";',
          "export const used = gh;",
        ].join("\n"),
        "workflows/bad.bpmn": '<bpmn:definitions><bpmn:process id="bad" name="clanker-jive[bot]" /></bpmn:definitions>\n',
      },
      async (packageRoot) => {
        const violations = await Effect.runPromise(pipe(auditWorkflowBoundary({ packageRoot }), Effect.provide(fsLayer)));
        expect(violations).toHaveLength(5);
        const formatted = formatBoundaryAuditFailure(violations);
        expect(formatted).toContain('package.json:devDependencies["jive-connector-github"] [manifest-dependency]');
        expect(formatted).toContain("src/index.ts:1 [source-import]");
        expect(formatted).toContain("src/index.ts:2 [hardcoded-connection-id]");
        expect(formatted).toContain("src/index.ts:3 [hardcoded-org-identity]");
        expect(formatted).toContain("workflows/bad.bpmn:1 [hardcoded-org-identity]");
        expect(formatted).toContain(WORKFLOW_BOUNDARY_RULE);
      },
    );
  });
});
