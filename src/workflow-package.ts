import { Schema } from "effect";

export const WorkflowManifest = Schema.fromJsonString(Schema.Struct({
  name: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  repository: Schema.optionalKey(Schema.Union([Schema.String, Schema.Struct({ url: Schema.String })])),
}));

export function workflowPackageOf(manifest: typeof WorkflowManifest.Type) {
  const url = typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url;
  const github = /^(?:(?:git\+)?https:\/\/github\.com\/|(?:git\+)?ssh:\/\/git@github\.com\/|git@github\.com:|github:)([\w.-]+\/[\w.-]+)\/?$/.exec(url ?? "")?.[1];
  return {
    name: manifest.name,
    version: manifest.version,
    ...(github === undefined ? {} : { repository: "https://github.com/" + github.replace(/\.git$/, "") }),
  };
}
