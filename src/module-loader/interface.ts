import { Context, Data, type Effect } from "effect";

export class ModuleNotLoadable extends Data.TaggedError("ModuleNotLoadable")<{
  readonly path: string;
  readonly reason: string;
}> {}

/** Loads a workflow package's own TypeScript modules, so the compiler can read the definitions they export. */
export interface IModuleLoader {
  loadExports(absolutePath: string): Effect.fn.Return<ReadonlyMap<string, unknown>, ModuleNotLoadable>;
}

export class ModuleLoader extends Context.Service<ModuleLoader, IModuleLoader>()("ModuleLoader") {}
