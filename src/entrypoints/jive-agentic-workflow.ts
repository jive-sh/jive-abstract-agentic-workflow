import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Option, pipe, Runtime } from "effect";
import { Cli, genPackageJsonSchema, runDevServer } from "jive-abstract-library";
import { version } from "../../package.json";
import { cicd, compileCommand } from "../cicd/hooks";

const jiveAgenticWorkflow = Cli.make("jive-agentic-workflow", {
  cicd,
  compile: compileCommand,
  dev: Cli.command({
    description: "watch this workflow package and keep its generated package.schema.json current while you work",
    flags: {},
    *run() {
      yield* Effect.promise(() => runDevServer({ genPackageJsonSchema, maybeWatchPaths: Option.none() }));
    },
  }),
});

BunRuntime.runMain(pipe(Cli.run(jiveAgenticWorkflow, { version }), Effect.provide(Cli.terminalLogger), Effect.provide(BunServices.layer)), {
  // A pipeline step waits for the process, not for whatever the command leaves open.
  teardown: (exit, onExit) =>
    Runtime.defaultTeardown(exit, (code) => {
      onExit(code);
      process.exit(code);
    }),
});
