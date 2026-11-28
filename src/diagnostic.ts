/** One problem in a workflow diagram: the file, the id of the element that causes it, and the line that element is on. */
export interface Diagnostic {
  readonly file: string;
  readonly line: number;
  readonly element: string;
  readonly message: string;
}

export const formatDiagnostic = (diagnostic: Diagnostic): string =>
  `${diagnostic.file}:${diagnostic.line} (${diagnostic.element}): ${diagnostic.message}`;
