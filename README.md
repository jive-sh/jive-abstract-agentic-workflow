# jive-abstract-agentic-workflow

The Jive abstract that agentic workflow packages extend (`jive create agentic workflow`). A workflow package writes its
steps as Effect code and draws each workflow as a BPMN 2.0 diagram whose elements bind to that code. This library reads
the diagram, validates it against what the package exports, and compiles both into a call of
`@jive-sh/workflow-platform`'s `Workflow.make`, whose result carries the graph the platform's Convex component runs and
the steps its workers run.

A workflow package's deploy only publishes it as a library. An organization (`jive-abstract-organization`), a Convex
app, installs the platform's component once per workflow it runs and registers each workflow's definition, which it
imports from `<package>/workflows`. Its `convex.config.ts` installs those components by the workflows' names alone,
which it imports from `<package>/workflow-names`, a module that imports nothing. Convex evaluates that config within
one second on every push, and the definitions would load every step's code into it. The organization also provides
the implementations of the standard interfaces steps use, such as saving files and running agents. So nothing a workflow package writes or this compiler generates names an
implementation: a workflow's settings are only `{ task, endStates, budgets }`.

Status: a working draft. The reader, the validator and the compiler work and are tested, and the code generated for
the `src/fixtures/limited-loop/` fixture typechecks against `@jive-sh/workflow-platform` 1.9.1. The hooks below are
written but haven't run in a pipeline, because no workflow package uses them yet.

## A workflow package

```
workflows/match-a-function.bpmn      the diagram: the workflow's contract
src/match-a-function.ts              exports matchAFunction: { task, endStates, budgets }
src/index.ts                         exports the steps, task schemas and other packages' workflows the diagrams bind to
src/generated/matchAFunction.ts      written by the compiler: Workflow.make({ name, ...settings, events, steps, lines })
src/generated/workflows.ts           written by the compiler: every workflow of the package, sub-workflows first
src/generated/workflow-names.ts      written by the compiler: each of those workflows' names, in the same order, importing nothing
```

Its six `jive:cicd:*` scripts run this package's CLI, `jive-agentic-workflow cicd <hook>`. Each hook is
jive-abstract-library's, and the build adds two steps around it: compiling `workflows/*.bpmn` into `src/generated/`
first, and then exporting `src/generated/workflows.ts` from the built package as `<package>/workflows` and
`src/generated/workflow-names.ts` as `<package>/workflow-names` (0.5.0). A package built before 0.5.0 has no
`<package>/workflow-names`, and jive-abstract-organization's Add workflow (0.23.0) refuses it until it is rebuilt.
Every generated definition carries the package's name and version from its manifest, and its GitHub repository, so an
organization can record its source at registration. The repository is the one the manifest's `repository` names or,
when it names none, the git remote the build runs in (0.5.0). jive-abstract-library refuses `repository` in a source
manifest and publishes it from that same remote, so a package built before 0.5.0 carries no repository.
`jive-agentic-workflow compile` runs the first step alone. `jive create agentic workflow` renders the sample package at
`src/template/` and asks for three names: `packageName` (`jive-agentic-workflow-<name>`), `workflowFileName` (the diagram's
and settings module's file name, `match-a-function`) and `workflowName` (the export, `matchAFunction`).

## The diagram

A workflow is a BPMN 2.0 XML file with one `bpmn:process`, drawn and edited in a BPMN editor such as bpmn-js. It is
read with bpmn-moddle, which has the `jive` extension (`xmlns:jive="https://jive.sh/schema/workflow/1"`) registered,
so every `jive:` attribute is a typed property and any other `jive:` attribute is an error. Every element binds to
code by an exported name in a `jive:` attribute, never by its name or label:

| What | BPMN element | `jive` attributes |
| --- | --- | --- |
| The workflow | `bpmn:process` | `jive:export`, `jive:module`: the settings `{ task, endStates, budgets }` that module exports (a path from the package root). The workflow's name is `jive:export`. Its `bpmn:documentation` child, when it has one, is the workflow's description (0.6.0): each line's indentation dropped, it becomes the generated `Workflow.make`'s `description`, which the workflow page shows at its top. |
| A task arrives | message start event | `jive:kind="task"`, `jive:schema`: the task schema `src/index.ts` exports, which must be the one the settings use |
| A field of the task changes | conditional start event | `jive:kind="change"`, `jive:field`; with `jive:resumes="<end state>"`, the change moves the task's flows waiting at that end state back onto the event's line |
| A timer | timer start event with a `timeCycle` such as `R/P1D`, `R/PT6H`, `R/PT30M`, `R/PT30S` or `R/P1W`; each tick creates one turn task, from the object `jive:turn` names, else from the task schema's defaults | `jive:kind="timer"`; with `jive:turn` (0.6.0), an object `src/index.ts` exports holding the turn task's fields as stored, so a workflow whose other events bring tasks with required fields keeps them required. It must decode through the task schema with no field the schema lacks. |
| A request | signal start event | `jive:kind="request"` |
| An item of a declared list | message start event; a `step.syncList` step of the workflow keeps one task per item, naming the event `"list"` | `jive:kind="list"`, `jive:key` (the string field naming each item), `jive:leftAs` (the end state of a task whose item left the list) |
| A code step | service task | `jive:kind="code"`, `jive:export` |
| An agent step | task | `jive:kind="agent"`, `jive:export` |
| A sub-workflow | call activity: another diagram's workflow in this package, or a built workflow `src/index.ts` exports | `jive:kind="workflow"`, `jive:export` |
| One sub-workflow task per entry of a list field | parallel multi-instance call activity; the step's one end state is `ended` | `jive:kind="workflow"`, `jive:export`, `jive:each` |
| A decision on a step's end states | exclusive gateway right after the step, one flow out named by each end state | `jive:ends`: the step's export |
| A capped loop, such as a verifier sending work back at most twice | a flow out of a step's end state: one out of its decision, or the one flow out of a step with one end state | `jive:limit`: how many times one flow may travel it, a whole number of at least 1; `jive:giveUp`: another of the step's end states, whose own flow has no limit. Once a flow has travelled the line that many times, the step's next end in this state leaves through `jive:giveUp` instead. The platform counts travels since the flow started or a change event last resumed it. A flow has both attributes or neither. |
| A join, such as the start of a loop | exclusive gateway with one flow out | none |
| A sub-workflow's fields back | the call activity of a workflow step without `jive:each` | `jive:returns`: fields, separated by spaces, copied from the sub-workflow's task onto this one when its end ends the step |
| Each sub-workflow task that reached one end state | the call activity of a workflow step with `jive:each` | `jive:collect`: the list field each such task's fields are appended to as it ends, starting this task's change events on it; `jive:collectWhen`: the sub-workflow's end state |
| An end state | end event | `jive:end` |

A step with one end state has one flow out to the next element. A step with several leads into its decision.

## Activity diagrams

Use `@jive-sh/workflow-platform` 2.7.0 or later with this compiler. Call `activityOfGraph(workflow.graph)` to
read the activity diagram from the same definition the workers run. The organization supplies task measurements separately.

- The process `name` sets the title. The workflow ID still comes from `jive:export`.
- For a task or request triggered by a resource, set both `jive:resource="workflow-diagram"` and
  `jive:eventTypes="comment reaction"` on the start event. Separate event names with spaces. Omit both for direct enqueueing.
- Set `activity` on a code or agent step to describe its work, question and effects. For a classification step,
  use `kind: "decision"` inside `activity`. Only specify `classifiers: [jev]` when the step calls Jev directly.
  A step that uses an organization’s classifier can display the model from its binding.
- On a call activity, include `bpmn:documentation` to describe what the parent waits for. The child step uses the
  call activity’s `name` as its title. This also applies to each item in a parallel call.
- Set `jive:guard="Revise the draft"` on an outgoing sequence flow to label its condition. Its `name` still
  identifies the end state that selects the branch. The guard leaves retry limits and routing unchanged.

## What fails

Each problem is reported as `<file>:<line> (<element id>): <message>`, with the line the element is written on, and
every problem in every diagram is reported at once:

- a step export, task schema or process settings that doesn't exist, or isn't a definition;
- a step bound with a kind (`code`, `agent`, `workflow`) other than its export's, or drawn as another BPMN element
  than its kind's;
- a decision flow named by an end state its step doesn't declare;
- a step end state with nowhere to go: no flow out of its decision is named by it, a step with several end states has
  no decision, or no flow leaves the step;
- an unknown event, an event drawn as another start event than its kind's, a task schema that isn't the workflow's,
  an unknown or non-list field, a timer without a repeating `timeCycle`, or a timer-started workflow whose task has a
  field without a default and no `jive:turn` (`{}` doesn't decode through its schema), a `jive:turn` naming no exported object or an object that doesn't decode through the task schema, or `jive:turn` on a start event that isn't a timer;
- a flow with `jive:limit` but no `jive:giveUp`, or the reverse; a limit on a flow that doesn't leave a step's decision or
  a step with one end state; a limit that isn't a whole number of at least 1; or a `jive:giveUp` that isn't one of that
  step's end states, is the end state the flow itself leaves on, or names an end state whose own flow has a limit too;
- an end event naming an end state the settings don't declare;
- a step that appears twice, or that nothing leads to;
- a `jive:` attribute the extension doesn't define, XML that isn't BPMN, or a BPMN element a workflow can't run yet
  (a parallel gateway, an intermediate or boundary event, a sub-process).

## Using it

```ts
import { BunServices } from "@effect/platform-bun";
import { compileWorkflowPackage, ModuleLoaderLive, writeGeneratedFiles } from "jive-abstract-agentic-workflow";

const program = Effect.gen(function* () {
  const files = yield* compileWorkflowPackage({ packageRoot, maybeGitRemoteUrl: Option.some("https://github.com/acme/acme-workflows.git") });
  yield* writeGeneratedFiles({ packageRoot, files });
});
```

`compileWorkflowPackage` loads the package's `src/index.ts` and each module a process names in `jive:module` in the running Bun process to
read what they export. It fails with `WorkflowContractInvalid` carrying every diagnostic. `maybeGitRemoteUrl` is the
repository the definitions name when the package's manifest names none; the build passes its git `remote.origin.url`.

## Developing

```
bun install
bun run typecheck
bun run test
```

`src/fixtures/decomp-workflows/` is a sample workflow package holding Match a function and Decompile game, and the
tests compile it. Its two diagrams are the samples bpmn-js renders, with `jive:schema` naming the exported task schemas.

`src/fixtures/limited-loop/` is a workflow package built with `@jive-sh/workflow-platform`'s own API: Check reply
sends a draft back to Answer at most twice, then gives up as `givenUp`. Its `src/generated/` files are the compiler's
output, kept in the repo so that `bun run typecheck` checks them against the platform version this package's dev
dependencies pin. A test fails when the compiler's output stops matching them, printing what it now emits; after a
deliberate change to the output, replace the files with that.
