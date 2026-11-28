import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, pipe, Runtime } from "effect";
import { Cli } from "jive-abstract-library";
import { version } from "../../package.json";
import { cicd, compileCommand } from "../cicd/hooks";

const jiveAgenticWorkflow = Cli.make("jive-agentic-workflow", { cicd, compile: compileCommand });

BunRuntime.runMain(pipe(Cli.run(jiveAgenticWorkflow, { version }), Effect.provide(Cli.terminalLogger), Effect.provide(BunServices.layer)), {
  // A pipeline step waits for the process, not for whatever the command leaves open.
  teardown: (exit, onExit) =>
    Runtime.defaultTeardown(exit, (code) => {
      onExit(code);
      process.exit(code);
    }),
});
