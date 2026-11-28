import { Effect, Layer } from "effect";
import { type IModuleLoader, ModuleLoader, ModuleNotLoadable } from "./interface";

/** Imports the module in this process; Bun runs TypeScript directly, so a package's `src` loads without a build. */
class ModuleLoaderImpl implements IModuleLoader {
  *loadExports(absolutePath: string): Effect.fn.Return<ReadonlyMap<string, unknown>, ModuleNotLoadable> {
    const namespace: Record<string, unknown> = yield* Effect.tryPromise({
      try: () => import(absolutePath),
      catch: (cause) => new ModuleNotLoadable({ path: absolutePath, reason: cause instanceof Error ? cause.message : String(cause) }),
    });
    return new Map(Object.entries(namespace));
  }
}

export const ModuleLoaderLive = Layer.succeed(ModuleLoader, new ModuleLoaderImpl());
