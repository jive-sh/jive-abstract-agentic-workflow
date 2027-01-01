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
the implementations of the standard interfaces steps use, such as saving files and running agents. A workflow
declares the resources and models it needs. The organization binds its resource names to connector accounts.

## Upgrading to 0.10.0

0.10.0 compiles for `@jive-sh/workflow-platform` 5.0. The diagrams stay as they are, and so do each workflow's graph and version.

1. Set `@jive-sh/workflow-platform` to `^5.0.0` in the package's peer dependencies and to `5.0.0` in its dev dependencies.
2. Write the steps as the platform's [Upgrading to 5.0](https://github.com/jive-sh/workflow-platform#upgrading-to-50) says. The
   settings keep `task`, `endStates`, `budgets`, `resources` and `modelGroups`. `retention` and `inProgress` are
   `maybeRetention` and `maybeInProgress`.
3. Run `bun run compile`. It refuses a step that isn't one of 5.0, and a setting under its old name.

## A workflow package

```
workflows/match-a-function.bpmn      the diagram: the workflow's contract
src/match-a-function.ts              exports matchAFunction with its task, end states, budgets, resources and model groups
src/index.ts                         exports the steps, task schemas and other packages' workflows the diagrams bind to
src/generated/matchAFunction.ts      written by the compiler: Workflow.make({ name, ...settings, events, steps, lines })
src/generated/workflows.ts           written by the compiler: every workflow of the package, sub-workflows first
src/generated/workflow-names.ts      written by the compiler: each of those workflows' names, in the same order, importing nothing
```

Its six plan-driven `jive:cicd:*` scripts (`jive:cicd:build:plan`, `jive:cicd:build`, `jive:cicd:audit`,
`jive:cicd:deploy:plan`, `jive:cicd:upload-artifacts`, `jive:cicd:deploy`) run this package's CLI,
`jive-agentic-workflow cicd <hook>` (for example, `"jive:cicd:build:plan": "jive-agentic-workflow cicd build-plan"`).
Migrated workflow packages omit `jive.cicd` and `jive:cicd:get-config` from `package.json`;
`jive-agentic-workflow cicd get-config` remains available during transition for unmigrated packages. `build-plan`
validates `package.json` and delegates to `jive-library cicd build-plan` to emit a `BuildPlan`. `deploy-plan` validates
`package.json` and delegates to `jive-library cicd deploy-plan`, emitting a `UnifiedDeployPlan` in plan mode or the
legacy per-environment `DeployPlan` when `JIVE_DEPLOY_ENVIRONMENT` is set. The build validates `package.json` and
writes `package.schema.json` via `jive-abstract-library`'s `buildPackageManifest` on non-platform legs, compiles
`workflows/*.bpmn` into `src/generated/`, runs jive-abstract-library's build, and then exports
`src/generated/workflows.ts` from the built package as `<package>/workflows` and `src/generated/workflow-names.ts` as
`<package>/workflow-names` (0.5.0), skipping `package.schema.json` and the `dist/base/package.json` export step on
platform-only `JIVE_BUILD_TARGET` legs (`isPlatformTarget`: `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`,
`windows-x64`). A package built before 0.5.0 has
no `<package>/workflow-names`, and jive-abstract-organization's Add workflow (0.23.0) refuses it until it is rebuilt.
Every generated definition carries the package's name and version from its manifest, and its GitHub repository, so an
organization can record its source at registration. The repository is the one the manifest's `repository` names or,
when it names none, the git remote the build runs in (0.5.0). A package without a git remote names none, and a remote
git can't read fails the build (0.9.0). jive-abstract-library refuses `repository` in a source
manifest and publishes it from that same remote, so a package built before 0.5.0 carries no repository.
`jive-agentic-workflow compile` runs the diagram compilation step alone, and `jive-agentic-workflow dev` watches the
package and keeps `package.schema.json` up to date while editing. `jive create agentic workflow` renders the sample
package at `src/template/` and asks for three names: `packageName` (`jive-agentic-workflow-<name>`), `workflowFileName`
(the diagram's and settings module's file name, `match-a-function`) and `workflowName` (the export, `matchAFunction`).

## What the audit needs

The audit hook is built with `jive-abstract-library`'s `defineAuditCommand` (supporting `--all` / `JIVE_AUDIT_FULL=1`).
It first validates `package.json` (including exact `"$schema": "./package.schema.json"`) and verifies `package.schema.json`
is present and up to date via `auditPackageManifest`. It then runs
[jive-abstract-library's audit](https://github.com/jive-sh/jive-abstract-library#the-shared-lint-and-format-settings) on
the workflow package's own code (the type check, affected tests, the lint that bans `null` and `undefined`, and the
format check) alongside the `boundaryAuditPhase` `AuditPhase` (0.15.0): workflow packages may depend on
`jive-resource-provider-*` abstractions, never on `jive-connector-*`, `jive-abstract-connector`, or organization
packages (in `package.json` or non-test `src/` imports), and non-test `src/` and `workflows/*.bpmn` must not hardcode
connector connection IDs or org-specific bot/repository identities. A package that `jive create agentic workflow` writes
passes it. An older package needs:

- `"jive:cicd:audit": "jive-agentic-workflow cicd audit"` in its `package.json`. The template before 0.9.0 wrote
  `tsc --noEmit -p tsconfig.json && bun test src` there, which runs none of the new checks. A check of the package's own goes
  after it: `jive-agentic-workflow cicd audit && <the other>`.
- a `tsconfig.json` that extends the one this package publishes, whose strict settings are jive-abstract-library's:

  ```json
  { "extends": "jive-abstract-agentic-workflow/tsconfig.json" }
  ```

  A package with TypeScript outside `src/` adds an `include` that names those folders too. In a Bun workspace, whose
  packages are installed [isolated](https://bun.com/docs/pm/isolated-installs), it also sets `preserveSymlinks` to `false`
  in its `compilerOptions`; the audit fails saying so. The build type-checks `src/` with this file too, so it changes
  together with the code its settings refuse.
- its code formatted. The audit prints the command that does it.
- `src/generated/` in its `.gitignore`, as the template has it. The type check reads the generated files, so one that doesn't
  match `@jive-sh/workflow-platform`'s types fails the audit. The lint and the format check leave out what `.gitignore`
  lists: the compiler writes each line as long as the diagram makes it, and quotes keys, which the formatter would change.

The type check reads `src/generated/` only once it has been written, by the build, as in the pipeline, or by
`jive-agentic-workflow compile`.

A hook runs the `jive-library` command of the jive-abstract-library this package depends on. Before 0.9.0 it ran whichever
one was on `PATH`.

## Choosing models

A package whose steps use a model declares groups in its workflow settings and assigns each such step one. Code-only
workflows need no model groups.

In [Answer a comment](src/fixtures/limited-loop/src/answer-a-comment.ts), the settings declare two accounts
that offer the same model. The order of the choices determines which account the workflow tries first.

```ts
const settings = {
  task: commentTask,
  endStates: ["answered", "unanswered"],
  budgets: { agents: 1, cpu: 1 },
  resources: {
    primary: { provider: "agentic", type: "generative-inference" },
    reserve: { provider: "agentic", type: "generative-inference" },
    review: { provider: "classifier", type: "classifier" },
  },
  modelGroups: {
    drafting: {
      kind: "agent",
      choices: [
        { resource: "primary", model: "claude-opus-5-6" },
        { resource: "reserve", model: "claude-opus-5-6" },
      ],
    },
    checking: { kind: "decision", choices: [{ resource: "review", model: "jev" }] },
  },
} as const

const step = Workflow.stepsWithModelsOf(settings.task, settings.modelGroups)
```

In the [step exports](src/fixtures/limited-loop/src/index.ts), `step.agent` selects `modelGroup: "drafting"`.
A classification step uses `step.decision` with its `activity` and `modelGroup: "checking"`.
Ordinary code and human steps omit `modelGroup`. Multiple steps can share a group. The generated workflow
imports the steps and spreads the settings into `Workflow.make`, which grants each step access to its group’s
resources. Keep the choices and assignments in TypeScript.

## The diagram

A workflow is a BPMN 2.0 XML file with one `bpmn:process`, drawn and edited in a BPMN editor such as bpmn-js. It is
read with bpmn-moddle, which has the `jive` extension (`xmlns:jive="https://jive.sh/schema/workflow/1"`) registered,
so every `jive:` attribute is a typed property and any other `jive:` attribute is an error. Every element binds to
code by an exported name in a `jive:` attribute, never by its name or label:

| What | BPMN element | `jive` attributes |
| --- | --- | --- |
| The workflow | `bpmn:process` | `jive:export` names the workflow settings. `jive:module` gives the module path from the package root. The workflow ID is the export name. The compiler removes indentation from each line of `bpmn:documentation` and uses the text as the workflow description. |
| A task arrives | message start event | `jive:kind="task"`, `jive:schema`: the task schema `src/index.ts` exports, which must be the one the settings use. A diagram may have several (0.17.0), each with its own `jive:resource` and `jive:eventTypes`: the event of a diagram's only task start event is `task`, and with several, each one's event takes its element's `id` |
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

## Inputs and outcomes

Set a start event’s `name` to the title readers should see, such as `Greeting requested` or `Every day`.
The compiler carries it into `events` as `maybeTitle`. Omitting the name keeps the platform’s default title.
Changing a title leaves the event ID and route intact.

Declare each step’s possible returns once in `endStates`. Each ID selects one outgoing queue. For example,
`endStates: [{ id: "drafted", label: "Ready for review" }]` gives the step one flow out. Its code returns
`Workflow.outcome("drafted")`. A step with several outcomes leads into an exclusive gateway. Name each outgoing
sequence flow with its outcome ID, even when two flows have the same destination.

An outcome declared as a string can take its label from `jive:guard` on that flow. For example,
[Answer a comment › Check reply](src/fixtures/limited-loop/workflows/answer-a-comment.bpmn) routes
`again` back to the drafting step. The [generated definition](src/fixtures/limited-loop/src/generated/answerAComment.ts)
calls `Workflow.withOutcomeLabels(checkReply, { ok: "Approved", again: "Revise the draft" })`.
The line still routes by `again` and keeps its retry limit. Use either an inline label or a guard for each ID.
For a parallel call, the guard on its sole outgoing flow labels `ended`.

A workflow that starts tasks from several resources has a task start event for each, and each event is named by its
element's `id`: an organization attaches a mapper to each with `Workflow.withEventMapper(workflow, "<id>", mapper)`, and
`deliverResourceEvent` names the event it starts a task at. `@jive-sh/workflow-platform` 7.2.0 still starts some tasks at a
fixed event: `createTask` without an `event` takes the first task event in the diagram, and the organization's comment
and feedback tasks start at `task`, so a workflow that answers diagram comments gives that start event the `id` `task`.

## Activity diagrams

Call `activityOfGraph(workflow.graph)` to
read the activity diagram from the same definition the workers run. The organization supplies task measurements separately.

- The process `name` sets the title. The workflow ID still comes from `jive:export`.
- For a task or request triggered by a resource, set both `jive:resource="workflow-diagram"` and
  `jive:eventTypes="comment reaction"` on the start event. Separate event names with spaces. Omit both for direct enqueueing.
- Set `maybeActivity` on a code or agent step, and `activity` on a decision, to describe its work, question and effects.
- On a call activity, include `bpmn:documentation` to describe what the parent waits for. The child step uses the
  call activity’s `name` as its title. This also applies to each item in a parallel call.

## What fails

Each problem is reported as `<file>:<line> (<element id>): <message>`, with the line the element is written on, and
every problem in every diagram is reported at once:

- missing or empty outcome lists, blank or repeated IDs, labels on unknown outcomes, or two labels for one outcome
- a missing, unknown or wrong-kind model group, an empty list of choices, a missing model or an incompatible resource
- a step export, task schema or process settings that doesn't exist, or isn't a definition;
- a step that isn't one of `@jive-sh/workflow-platform` 5, such as one a package built with version 4 exports, and a setting under
  the name version 4 had for it (0.10.0);
- `jive:export="workflows"`, whose generated file is the one that lists the package's workflows (0.10.0; the definition used to be
  lost without a word);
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
- with several task start events (0.17.0), one whose element `id` is the event another start event compiles to (`request`,
  `list`, `change.<field>` or `timer.<count>.<unit>`), is longer than the 194 characters a comment on the event can name, or
  is `__proto__`, which the platform can't keep as an event;
- two elements with one `id`, at the second (0.17.0; moddle's message used to name neither);
- two diagrams whose processes name one `jive:export`, which names the generated file (0.9.0; the second used to overwrite
  the first without a word);
- an element without an `id`, and a flow that starts at or leads to something outside the workflow's flow, such as an
  annotation (0.9.0; such a step, event, gateway or flow used to be left out of the compiled workflow without a word);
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
bun run jive:cicd:audit   # type check, tests, lint and format check
bun run jive:cicd:build   # dist/base and the platform packages, then the template
```

`bun run typecheck` and `bun run test` run the first two checks alone. The package has itself as a dev dependency
(`file:.`, a link to this folder), since the `tsconfig.json` of the sample package in `src/template/` extends this package's.
`src/cicd/hooks.test.ts` copies that sample out of this repository and audits it, once as it is and once with a mistake for each
check to find.

`src/fixtures/decomp-workflows/` is a sample workflow package holding Match a function and Decompile game, and the
tests compile it. Its two diagrams are the samples bpmn-js renders, with `jive:schema` naming the exported task schemas.

`src/fixtures/limited-loop/` is a workflow package built with `@jive-sh/workflow-platform`'s own API: Check reply
sends a draft back to Answer at most twice, then gives up as `givenUp`. Its `src/generated/` files are the compiler's
output, formatted, and kept in the repo so that `bun run typecheck` checks them against the platform version this package's dev
dependencies pin. A test formats the compiler's output and fails when it stops matching them, printing what it now is; after
a deliberate change to the output, replace the files with that.
