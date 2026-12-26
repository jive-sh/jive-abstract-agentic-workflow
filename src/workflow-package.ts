import { Array as Arr, Option, pipe, Schema, String as Str } from "effect";

export const WorkflowManifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.NonEmptyString,
    version: Schema.NonEmptyString,
    repository: Schema.OptionFromOptionalKey(Schema.Union([Schema.String, Schema.Struct({ url: Schema.String })])),
  }),
);

/** The platform's `WorkflowPackage`, as a generated definition carries it. */
export const SourcePackage = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  repository: Schema.OptionFromOptionalKey(Schema.String),
});

const GITHUB_REPOSITORY = /^(?:(?:git\+)?https:\/\/github\.com\/|(?:git\+)?ssh:\/\/git@github\.com\/|git@github\.com:|github:)([\w.-]+\/[\w.-]+)\/?$/;

/**
 * The package a compiled workflow comes from, which its definition carries (`Workflow.make({ maybePackage })`): the manifest's
 * name and version, and the GitHub repository the manifest's `repository` names or, when it names none, the git remote the
 * package is built in. jive-abstract-library refuses `repository` in a source manifest and publishes it from that same
 * remote, so a workflow package built with it names its repository only through the remote.
 */
export function workflowPackageOf(input: {
  readonly manifest: typeof WorkflowManifest.Type;
  readonly maybeGitRemoteUrl: Option.Option<string>;
}): typeof SourcePackage.Type {
  const { manifest } = input;
  return {
    name: manifest.name,
    version: manifest.version,
    repository: pipe(
      Option.map(manifest.repository, (declared) => (typeof declared === "string" ? declared : declared.url)),
      Option.orElse(() => input.maybeGitRemoteUrl),
      Option.flatMap(Str.match(GITHUB_REPOSITORY)),
      Option.flatMap(Arr.get(1)),
      Option.map((ownerAndName) => `https://github.com/${ownerAndName.replace(/\.git$/, "")}`),
    ),
  };
}
