// bpmn-moddle 10.3.1 declares no types for its main export: its package.json gives types only to "bpmn-moddle/types",
// and those describe the BPMN element types, not `BpmnModdle`. This declares the one call this package makes; its
// result is decoded with Effect Schema in read-workflow-diagram.ts.
declare module "bpmn-moddle" {
  export class BpmnModdle {
    constructor(packages?: Readonly<Record<string, unknown>>);
    fromXML(xml: string): Promise<{ readonly rootElement: unknown; readonly warnings: ReadonlyArray<unknown> }>;
  }
}
