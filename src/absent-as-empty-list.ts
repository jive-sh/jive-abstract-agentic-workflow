import { Effect, Schema } from "effect";

/** An object's list property that means the same left out as empty. */
export const absentAsEmptyList = <S extends Schema.Constraint>(item: S) => Schema.Array(item).pipe(Schema.withDecodingDefaultKey(Effect.succeed([])));
