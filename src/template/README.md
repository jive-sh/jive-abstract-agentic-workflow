# jive-agentic-workflow-sample

An agentic workflow package that
[`jive-abstract-agentic-workflow`](https://github.com/jive-sh/jive-abstract-agentic-workflow) compiles, builds and
publishes. The workflow is drawn in [`workflows/sample-workflow.bpmn`](workflows/sample-workflow.bpmn), and every
element of it binds by a `jive:` attribute to a value [`src/index.ts`](src/index.ts) exports: its steps, its task schema,
and its settings `{ task, endStates, budgets }` in [`src/sample-workflow.ts`](src/sample-workflow.ts).

The process name sets the diagram title. The start event’s name labels the input “Greeting requested”.
[Sample workflow › Greet](src/index.ts) returns `greeted`. Its outcome label “Greeting written” names the
queue leading to the end event. Call `activityOfGraph` from `@jive-sh/workflow-platform` with the compiled
workflow’s `graph` to read the diagram.

This code step needs no model. For an agent or classification step, declare
[resources and model groups](https://github.com/jive-sh/jive-abstract-agentic-workflow#choosing-models) in
the workflow settings, build the steps with `Workflow.stepsWithModelsOf(sampleTask, sampleWorkflow.modelGroups)` and
select the group by name on the step.

`bun run compile` checks the diagram against that code and writes `src/generated/`, a call of
`@jive-sh/workflow-platform`'s `Workflow.make` per diagram. Each `jive:cicd:*` script runs the abstract's
`jive-agentic-workflow` CLI. The audit type-checks, tests, lints and format-checks this package, and
[bans `null` and `undefined`](https://github.com/jive-sh/jive-abstract-library#the-shared-lint-and-format-settings): a value
that may be absent is an Effect `Option`, as the task's `greeting` is in [`src/sample-task.ts`](src/sample-task.ts). A push
to `main` with a new `version` publishes the package, and an organization runs its workflows by importing
`jive-agentic-workflow-sample/workflows`. The organization's `convex.config.ts` installs one component per workflow by the
names `jive-agentic-workflow-sample/workflow-names` lists, a module that imports nothing.
