import { TaskSchema } from "@jive-sh/workflow-platform";
import { Schema } from "effect";

export const sampleTask = TaskSchema.make({
  fields: Schema.Struct({ name: Schema.String, greeting: Schema.OptionFromOptionalKey(Schema.String) }),
});
