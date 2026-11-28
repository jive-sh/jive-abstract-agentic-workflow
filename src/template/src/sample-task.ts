import { Schema } from "effect";

export const sampleTask = {
  fields: Schema.Struct({ name: Schema.String, greeting: Schema.optionalKey(Schema.String) }),
  files: [],
};
