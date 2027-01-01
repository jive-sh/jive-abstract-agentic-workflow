import { Option } from "effect";

/**
 * The id of a workflow's one task event: every workflow compiled before several task start events were allowed has
 * it, and `@jive-sh/workflow-platform` starts tasks there by name (`createTask` without an event takes the first task
 * event; comment and feedback tasks name `"task"`).
 */
export const TASK_EVENT_ID = "task";

/**
 * The id of the event a task start event compiles to: `task` when it is the diagram's only task start event, so no
 * installed workflow's graph changes, and otherwise the start event's own element id, so each of several has its own.
 */
export const taskEventIdOf = (input: { readonly element: string; readonly taskStartEvents: number }): string =>
  input.taskStartEvents === 1 ? TASK_EVENT_ID : input.element;

/** `@jive-sh/workflow-platform`'s `MAX_ELEMENT_KEY`: a comment names an event as `event:<id>`, in at most this many characters. */
const MAX_ELEMENT_KEY = 200;
const ELEMENT_KEY_PREFIX = "event:";

/**
 * Why `@jive-sh/workflow-platform` can't take an element id as an event's id, or none when it can. bpmn-moddle already
 * refuses an id that isn't an XML name, so none holds a space. The platform's comments refuse an element key
 * (`event:<id>`) longer than `MAX_ELEMENT_KEY` characters, counted as a person counts them (`refuseElementKey`), and it
 * keeps a workflow's events and their mappers in objects keyed by id, where `__proto__` sets the object's prototype
 * instead of adding the event.
 */
export const eventIdProblem = (id: string): Option.Option<string> => {
  if ([...ELEMENT_KEY_PREFIX, ...id].length > MAX_ELEMENT_KEY) {
    return Option.some(`a comment on the event names it by its id, which is at most ${MAX_ELEMENT_KEY - ELEMENT_KEY_PREFIX.length} characters`);
  }
  if (id === "__proto__") return Option.some("the platform keeps events in objects keyed by id, where __proto__ is no key");
  return Option.none();
};
