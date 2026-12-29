import { Array as Arr, Effect, FileSystem, Option, Path, pipe, Schema } from "effect";
import ts from "typescript";

export const WORKFLOW_BOUNDARY_RULE =
  "Workflow packages must depend on `jive-resource-provider-*` abstractions, never on specific connectors or org-specific resources/identities; bind connectors and org-specific config in the organization package.";

export type BoundaryRuleId = "manifest-dependency" | "source-import" | "hardcoded-connection-id" | "hardcoded-org-identity";

export interface BoundaryViolation {
  readonly rule: BoundaryRuleId;
  readonly file: string;
  /** 1-indexed line number in source/BPMN files, or JSON field path in `package.json`. */
  readonly location: string;
  readonly value: string;
  readonly message: string;
}

export const formatBoundaryViolation = (violation: BoundaryViolation): string =>
  `${violation.file}:${violation.location} [${violation.rule}]: ${violation.message} (${WORKFLOW_BOUNDARY_RULE})`;

export const formatBoundaryAuditFailure = (violations: ReadonlyArray<BoundaryViolation>): string =>
  `workflow boundary audit failed with ${violations.length} violation${violations.length === 1 ? "" : "s"}:\n${violations.map(formatBoundaryViolation).join("\n")}`;

const DEPENDENCY_SECTIONS = ["dependencies", "peerDependencies", "optionalDependencies", "devDependencies"] as const;

const DependencyMap = Schema.OptionFromOptionalKey(Schema.Record(Schema.String, Schema.Unknown));
const ManifestDependencies = Schema.fromJsonString(
  Schema.Struct({
    dependencies: DependencyMap,
    peerDependencies: DependencyMap,
    optionalDependencies: DependencyMap,
    devDependencies: DependencyMap,
  }),
);

const RESOURCE_PROVIDER_PACKAGE = /^(?:@[^/]+\/)?jive-resource-provider-/i;
const CONNECTOR_PACKAGE = /^(?:@[^/]+\/)?jive-connector-/i;
const ABSTRACT_CONNECTOR_PACKAGE = /^(?:@[^/]+\/)?jive-abstract-connector$/i;
const ABSTRACT_ORGANIZATION_PACKAGE = /^(?:@[^/]+\/)?jive-abstract-organization$/i;
const ORGANIZATION_PACKAGE = /^(?:@[^/]+\/)?[a-z0-9][a-z0-9._-]*-organization$/i;

const SOURCE_FILE_EXTENSION = /\.[cm]?[jt]sx?$/i;
const TEST_FILE_PATTERN = /\.test(?:-d)?\.[cm]?[jt]sx?$/i;

/** Returns the forbidden package category if a package name crosses the workflow-to-resource-provider boundary. */
export const classifyForbiddenPackage = (packageName: string): Option.Option<string> => {
  if (RESOURCE_PROVIDER_PACKAGE.test(packageName)) return Option.none();
  if (CONNECTOR_PACKAGE.test(packageName)) return Option.some("connector package");
  if (ABSTRACT_CONNECTOR_PACKAGE.test(packageName)) return Option.some("connector abstraction package");
  if (ABSTRACT_ORGANIZATION_PACKAGE.test(packageName)) return Option.some("organization abstraction package");
  if (ORGANIZATION_PACKAGE.test(packageName)) return Option.some("organization package");
  return Option.none();
};

/** Extracts the npm package name from a `npm:<pkg>[@<version>]` alias range, if the value uses the `npm:` protocol. */
const npmAliasTargetPackage = (specifier: string): Option.Option<string> => {
  if (!specifier.startsWith("npm:")) return Option.none();
  const rest = specifier.slice("npm:".length);
  if (rest.length === 0) return Option.none();
  if (rest.startsWith("@")) {
    const slashIndex = rest.indexOf("/");
    if (slashIndex === -1) return Option.none();
    const versionAt = rest.indexOf("@", slashIndex + 1);
    return Option.some(versionAt === -1 ? rest : rest.slice(0, versionAt));
  }
  const versionAt = rest.indexOf("@");
  return Option.some(versionAt === -1 ? rest : rest.slice(0, versionAt));
};

/** Extracts the bare package name from a module import specifier, returning `Option.none()` for relative/absolute/protocol paths. */
const packageNameOfImport = (specifier: string): Option.Option<string> => {
  if (specifier.length === 0 || specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("node:") || specifier.startsWith("bun:")) {
    return Option.none();
  }
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    const maybeScope = Arr.get(parts, 0);
    const maybeName = Arr.get(parts, 1);
    return Option.flatMap(maybeScope, (scope) => Option.flatMap(maybeName, (name) => (name.length > 0 ? Option.some(`${scope}/${name}`) : Option.none())));
  }
  const maybeFirst = Arr.head(specifier.split("/"));
  return Option.filter(maybeFirst, (segment) => segment.length > 0);
};

interface LiteralPattern {
  readonly rule: "hardcoded-connection-id" | "hardcoded-org-identity";
  readonly pattern: RegExp;
  readonly templateHeadOnly: boolean;
  readonly describe: (matched: string) => string;
}

const LITERAL_PATTERNS: ReadonlyArray<LiteralPattern> = [
  {
    rule: "hardcoded-connection-id",
    pattern: /(?<![A-Za-z0-9_/-])[a-zA-Z][a-zA-Z0-9_-]*[:.]jd7[a-zA-Z0-9]{3,}\b/g,
    templateHeadOnly: false,
    describe: (matched) => `hardcoded connector connection ID "${matched}"`,
  },
  {
    rule: "hardcoded-connection-id",
    pattern: /(?<![A-Za-z0-9_/-])[a-zA-Z][a-zA-Z0-9_-]*[:.]jd7$/g,
    templateHeadOnly: true,
    describe: (matched) => `hardcoded connector connection ID prefix "${matched}"`,
  },
  {
    rule: "hardcoded-connection-id",
    pattern: /(?<![A-Za-z0-9_/-])(?:computeDigitalOcean|digitalOcean|compute-digitalocean|jive-connector-[a-z0-9-]+)[:.][A-Za-z0-9_-]+/g,
    templateHeadOnly: false,
    describe: (matched) => `hardcoded connector connection ID "${matched}"`,
  },
  {
    rule: "hardcoded-connection-id",
    pattern: /(?<![A-Za-z0-9_/-])(?:computeDigitalOcean|digitalOcean|compute-digitalocean|jive-connector-[a-z0-9-]+)[:.]$/g,
    templateHeadOnly: true,
    describe: (matched) => `hardcoded connector connection ID prefix "${matched}"`,
  },
  {
    rule: "hardcoded-org-identity",
    pattern: /\b(?:jive(?:-[a-z0-9-]+)?|[a-z0-9-]+-jive)\[bot\]/gi,
    templateHeadOnly: false,
    describe: (matched) => `hardcoded org-specific bot identity "${matched}"`,
  },
  {
    rule: "hardcoded-org-identity",
    pattern: /(?:github\.com[:/])jive-sh(?:\/[A-Za-z0-9_.-]*)?/gi,
    templateHeadOnly: false,
    describe: (matched) => `hardcoded org repository coordinate "${matched}"`,
  },
  {
    rule: "hardcoded-org-identity",
    pattern: /(?<![@A-Za-z0-9_-])jive-sh\/[A-Za-z0-9_.-]+/g,
    templateHeadOnly: false,
    describe: (matched) => `hardcoded org repository coordinate "${matched}"`,
  },
  {
    rule: "hardcoded-org-identity",
    pattern: /(?<![@A-Za-z0-9_-])jive-sh\/$/g,
    templateHeadOnly: true,
    describe: (matched) => `hardcoded org repository coordinate prefix "${matched}"`,
  },
  {
    rule: "hardcoded-org-identity",
    pattern: /(?<![A-Za-z0-9_-])(?:@[^/\s"'`]+\/)?jive-connector-[a-z0-9-]+/gi,
    templateHeadOnly: false,
    describe: (matched) => `hardcoded connector package name "${matched}"`,
  },
  {
    rule: "hardcoded-org-identity",
    pattern: /(?<![A-Za-z0-9_-])(?:@[^/\s"'`]+\/)?jive-abstract-connector\b/gi,
    templateHeadOnly: false,
    describe: (matched) => `hardcoded connector abstraction package name "${matched}"`,
  },
  {
    rule: "hardcoded-org-identity",
    pattern: /(?<![A-Za-z0-9_-])(?:@[^/\s"'`]+\/)?jive-abstract-organization\b/gi,
    templateHeadOnly: false,
    describe: (matched) => `hardcoded organization abstraction package name "${matched}"`,
  },
];

const scanLiteralText = (input: {
  readonly file: string;
  readonly line: number;
  readonly text: string;
  readonly isTemplateHead: boolean;
}): ReadonlyArray<BoundaryViolation> => {
  const violations: Array<BoundaryViolation> = [];
  const matchedSpans: Array<{ readonly start: number; readonly end: number }> = [];
  const isCovered = (start: number, end: number) => matchedSpans.some((span) => start >= span.start && end <= span.end);

  for (const entry of LITERAL_PATTERNS) {
    if (entry.templateHeadOnly && !input.isTemplateHead) continue;
    const regex = new RegExp(entry.pattern.source, entry.pattern.flags);
    for (const match of input.text.matchAll(regex)) {
      const value = match[0];
      const start = match.index;
      const end = start + value.length;
      if (isCovered(start, end)) continue;
      matchedSpans.push({ start, end });
      violations.push({
        rule: entry.rule,
        file: input.file,
        location: String(input.line),
        value,
        message: entry.describe(value),
      });
    }
  }
  return violations;
};

/** Checks `package.json` dependency sections for forbidden connector or organization packages. */
export const auditManifestDependencies = (manifestText: string): Effect.Effect<ReadonlyArray<BoundaryViolation>, Schema.SchemaError> =>
  pipe(
    Schema.decodeEffect(ManifestDependencies)(manifestText),
    Effect.map((manifest) => {
      const violations: Array<BoundaryViolation> = [];
      for (const section of DEPENDENCY_SECTIONS) {
        const maybeDeps = manifest[section];
        if (Option.isNone(maybeDeps)) continue;
        for (const [depName, depRange] of Object.entries(maybeDeps.value).sort(([a], [b]) => a.localeCompare(b))) {
          const maybeCategory = classifyForbiddenPackage(depName);
          if (Option.isSome(maybeCategory)) {
            violations.push({
              rule: "manifest-dependency",
              file: "package.json",
              location: `${section}["${depName}"]`,
              value: depName,
              message: `forbidden ${maybeCategory.value} "${depName}" in ${section}`,
            });
            continue;
          }
          if (typeof depRange === "string") {
            const maybeAliasTarget = npmAliasTargetPackage(depRange);
            const maybeAliasCategory = Option.flatMap(maybeAliasTarget, classifyForbiddenPackage);
            if (Option.isSome(maybeAliasTarget) && Option.isSome(maybeAliasCategory)) {
              violations.push({
                rule: "manifest-dependency",
                file: "package.json",
                location: `${section}["${depName}"]`,
                value: depRange,
                message: `forbidden ${maybeAliasCategory.value} "${maybeAliasTarget.value}" (aliased as "${depName}") in ${section}`,
              });
            }
          }
        }
      }
      return violations;
    }),
  );

/** Audits one TypeScript/JavaScript source file for forbidden imports and hardcoded connector/org literals. */
export const auditSourceFile = (input: { readonly file: string; readonly source: string }): ReadonlyArray<BoundaryViolation> => {
  const sourceFile = ts.createSourceFile(input.file, input.source, ts.ScriptTarget.Latest, true);
  const violations: Array<BoundaryViolation> = [];
  const importSpecifierNodes = new Set<ts.Node>();

  const lineOf = (node: ts.Node): number => sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

  const checkImportSpecifier = (node: ts.StringLiteralLike) => {
    importSpecifierNodes.add(node);
    const specifier = node.text;
    const maybeCategory = Option.flatMap(packageNameOfImport(specifier), classifyForbiddenPackage);
    if (Option.isSome(maybeCategory)) {
      violations.push({
        rule: "source-import",
        file: input.file,
        location: String(lineOf(node)),
        value: specifier,
        message: `forbidden ${maybeCategory.value} import "${specifier}"`,
      });
    }
  };

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      checkImportSpecifier(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node)) {
      const maybeSpecifier = Option.fromUndefinedOr(node.moduleSpecifier);
      if (Option.isSome(maybeSpecifier) && ts.isStringLiteralLike(maybeSpecifier.value)) {
        checkImportSpecifier(maybeSpecifier.value);
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      checkImportSpecifier(node.moduleReference.expression);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      const maybeFirstArg = Arr.head(node.arguments);
      if ((isDynamicImport || isRequire) && Option.isSome(maybeFirstArg) && ts.isStringLiteralLike(maybeFirstArg.value)) {
        checkImportSpecifier(maybeFirstArg.value);
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
      checkImportSpecifier(node.argument.literal);
    }

    if (!importSpecifierNodes.has(node)) {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        violations.push(...scanLiteralText({ file: input.file, line: lineOf(node), text: node.text, isTemplateHead: false }));
      } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node)) {
        violations.push(...scanLiteralText({ file: input.file, line: lineOf(node), text: node.text, isTemplateHead: true }));
      } else if (ts.isTemplateTail(node)) {
        violations.push(...scanLiteralText({ file: input.file, line: lineOf(node), text: node.text, isTemplateHead: false }));
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return violations;
};

/** Strips XML comments while keeping newlines so reported BPMN line numbers match the original file. */
const stripXmlCommentsPreservingLines = (xml: string): string => xml.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ""));

/** Audits one BPMN diagram file (outside XML comments) for hardcoded connector IDs or org-specific identities. */
export const auditBpmnFile = (input: { readonly file: string; readonly source: string }): ReadonlyArray<BoundaryViolation> => {
  const withoutComments = stripXmlCommentsPreservingLines(input.source);
  const violations: Array<BoundaryViolation> = [];
  const lines = withoutComments.split("\n");
  for (const [index, lineText] of lines.entries()) {
    violations.push(...scanLiteralText({ file: input.file, line: index + 1, text: lineText, isTemplateHead: false }));
  }
  return violations;
};

const collectMatchingFiles = Effect.fn("collectMatchingFiles")(function* (input: {
  readonly baseDir: string;
  readonly relativeRoot: string;
  readonly shouldSkipDirectory: (relativeDir: string) => boolean;
  readonly shouldIncludeFile: (relativeFile: string) => boolean;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const results: Array<string> = [];
  if (!(yield* fileSystem.exists(input.baseDir))) return results;
  const pending: Array<{ readonly absoluteDir: string; readonly relativeDir: string }> = [{ absoluteDir: input.baseDir, relativeDir: input.relativeRoot }];

  while (pending.length > 0) {
    const maybeCurrent = Option.fromUndefinedOr(pending.shift());
    if (Option.isNone(maybeCurrent)) break;
    const { absoluteDir, relativeDir } = maybeCurrent.value;
    const entries = [...(yield* fileSystem.readDirectory(absoluteDir))].sort();
    for (const entry of entries) {
      const absoluteEntry = path.join(absoluteDir, entry);
      const relativeEntry = `${relativeDir}/${entry}`;
      const info = yield* fileSystem.stat(absoluteEntry);
      if (info.type === "Directory") {
        if (!input.shouldSkipDirectory(relativeEntry)) {
          pending.push({ absoluteDir: absoluteEntry, relativeDir: relativeEntry });
        }
      } else if (info.type === "File" && input.shouldIncludeFile(relativeEntry)) {
        results.push(relativeEntry);
      }
    }
  }
  return results.sort();
});

/**
 * Audits a workflow package at `packageRoot` against the workflow-to-resource-provider architectural boundary:
 * 1. `package.json` dependencies must not reference connectors or organization packages.
 * 2. Non-test `src/` modules (excluding `src/generated/**`) must not import connectors or organization packages.
 * 3. Non-test `src/` modules and `workflows/*.bpmn` must not hardcode connector connection IDs or org-specific identities.
 */
export const auditWorkflowBoundary = Effect.fn("auditWorkflowBoundary")(function* (input: { readonly packageRoot: string }) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const violations: Array<BoundaryViolation> = [];

  const manifestText = yield* fileSystem.readFileString(path.join(input.packageRoot, "package.json"));
  violations.push(...(yield* auditManifestDependencies(manifestText)));

  const sourceFiles = yield* collectMatchingFiles({
    baseDir: path.join(input.packageRoot, "src"),
    relativeRoot: "src",
    shouldSkipDirectory: (relativeDir) => relativeDir === "src/generated" || relativeDir.endsWith("/node_modules"),
    shouldIncludeFile: (relativeFile) => SOURCE_FILE_EXTENSION.test(relativeFile) && !TEST_FILE_PATTERN.test(relativeFile),
  });
  for (const relativeFile of sourceFiles) {
    const source = yield* fileSystem.readFileString(path.join(input.packageRoot, relativeFile));
    violations.push(...auditSourceFile({ file: relativeFile, source }));
  }

  const bpmnFiles = yield* collectMatchingFiles({
    baseDir: path.join(input.packageRoot, "workflows"),
    relativeRoot: "workflows",
    shouldSkipDirectory: () => false,
    shouldIncludeFile: (relativeFile) => relativeFile.endsWith(".bpmn"),
  });
  for (const relativeFile of bpmnFiles) {
    const source = yield* fileSystem.readFileString(path.join(input.packageRoot, relativeFile));
    violations.push(...auditBpmnFile({ file: relativeFile, source }));
  }

  const result: ReadonlyArray<BoundaryViolation> = violations;
  return result;
});
