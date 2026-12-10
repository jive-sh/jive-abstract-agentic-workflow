import { Option, Schema } from "effect";

export const WorkflowManifest = Schema.fromJsonString(Schema.Struct({
  name: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  repository: Schema.optionalKey(Schema.Union([Schema.String, Schema.Struct({ url: Schema.String })])),
}));

/**
 * The package a compiled workflow comes from, which its definition carries (`Workflow.make({ package })`): the manifest's
 * name and version, and the GitHub repository the manifest's `repository` names or, when it names none, the git remote the
 * package is built in. jive-abstract-library refuses `repository` in a source manifest and publishes it from that same
 * remote, so a workflow package built with it names its repository only through the remote.
 */
export function workflowPackageOf(input: { readonly manifest: typeof WorkflowManifest.Type; readonly maybeGitRemoteUrl: Option.Option<string> }) {
  const { manifest } = input;
  const declared = typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url;
  const url = declared !== undefined ? declared : Option.getOrUndefined(input.maybeGitRemoteUrl);
  const github = /^(?:(?:git\+)?https:\/\/github\.com\/|(?:git\+)?ssh:\/\/git@github\.com\/|git@github\.com:|github:)([\w.-]+\/[\w.-]+)\/?$/.exec(url ?? "")?.[1];
  return {
    name: manifest.name,
    version: manifest.version,
    ...(github === undefined ? {} : { repository: "https://github.com/" + github.replace(/\.git$/, "") }),
  };
}
