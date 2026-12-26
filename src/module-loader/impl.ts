import { Effect, flow, Layer, pipe, Schema } from "effect";
import { type IModuleLoader, ModuleLoader, ModuleNotLoadable } from "./interface";

const decodeNamespace = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown));

/** Imports the module in this process; Bun runs TypeScript directly, so a package's `src` loads without a build. */
class ModuleLoaderImpl implements IModuleLoader {
  *loadExports(absolutePath: string): Effect.fn.Return<ReadonlyMap<string, unknown>, ModuleNotLoadable> {
    const namespace = yield* pipe(
      Effect.tryPromise({ try: () => import(absolutePath), catch: (cause) => (cause instanceof Error ? cause.message : String(cause)) }),
      Effect.flatMap(
        flow(
          decodeNamespace,
          Effect.mapError((error) => error.message),
        ),
      ),
      Effect.mapError((reason) => new ModuleNotLoadable({ path: absolutePath, reason })),
    );
    return new Map(Object.entries(namespace));
  }
}

export const ModuleLoaderLive = Layer.succeed(ModuleLoader, new ModuleLoaderImpl());
