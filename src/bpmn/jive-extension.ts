/** The XML namespace of the `jive:` attributes that bind a BPMN diagram's elements to a workflow package's code. */
export const JIVE_NAMESPACE = "https://jive.sh/schema/workflow/1";

const attribute = (name: string) => ({ name, isAttr: true, type: "String" });

/**
 * The `jive` extension as a moddle package, so bpmn-moddle reads each `jive:` attribute as a typed property of its
 * element and reports any other `jive:` attribute as unknown.
 */
export const jiveModdleExtension = {
  name: "Jive",
  uri: JIVE_NAMESPACE,
  prefix: "jive",
  xml: { tagAlias: "lowerCase" },
  types: [
    { name: "Process", extends: ["bpmn:Process"], properties: [attribute("export"), attribute("module")] },
    {
      name: "StartEvent",
      extends: ["bpmn:StartEvent"],
      properties: [
        attribute("kind"),
        attribute("schema"),
        attribute("field"),
        attribute("resumes"),
        attribute("key"),
        attribute("leftAs"),
        attribute("turn"),
        attribute("resource"),
        attribute("eventTypes"),
      ],
    },
    {
      name: "Activity",
      extends: ["bpmn:Activity"],
      properties: [attribute("kind"), attribute("export"), attribute("each"), attribute("returns"), attribute("collect"), attribute("collectWhen")],
    },
    { name: "ExclusiveGateway", extends: ["bpmn:ExclusiveGateway"], properties: [attribute("ends")] },
    { name: "EndEvent", extends: ["bpmn:EndEvent"], properties: [attribute("end")] },
    { name: "SequenceFlow", extends: ["bpmn:SequenceFlow"], properties: [attribute("limit"), attribute("giveUp"), attribute("guard")] },
  ],
};
