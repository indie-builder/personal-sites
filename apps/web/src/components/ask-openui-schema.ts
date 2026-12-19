import type { ComponentGroup } from "@openuidev/react-lang";

export const ALLOWED_COMPONENT_GROUPS: ComponentGroup[] = [
  {
    name: "Layout",
    components: ["Stack", "Tabs", "TabItem", "Accordion", "AccordionItem", "Steps", "StepsItem", "Separator"],
  },
  {
    name: "Content",
    components: ["Card", "CardHeader", "TextContent", "MarkDownRenderer", "Callout", "TextCallout", "CodeBlock", "InlineHeader"],
  },
  {
    name: "Tables",
    components: ["Table", "Col"],
  },
  {
    name: "Buttons",
    components: ["Button", "Buttons", "IconButton"],
  },
  {
    name: "Data Display",
    components: ["TagBlock", "Tag", "Icon", "EntityList"],
  },
];

// 与 @openuidev/lang-core compileSchema 完全一致的静态位置参数 Schema（字段顺序严格与
// ask-openui-prompt.json 对齐，禁止重排）；不依赖 zod 或 genui-lib 全量桶。
const FLEX_PROPERTIES = {
  direction: { type: "string", enum: ["row", "column"] },
  gap: { type: "string", enum: ["none", "xs", "s", "m", "l", "xl", "2xl"] },
  align: { type: "string", enum: ["start", "center", "end", "stretch", "baseline"] },
  justify: { type: "string", enum: ["start", "center", "end", "between", "around", "evenly"] },
  wrap: { type: "boolean" },
};

const ACTION_EXPRESSION_DEF = {
  anyOf: [
    {
      type: "object",
      properties: { type: { type: "string", const: "open_url" }, url: { type: "string" } },
      required: ["type", "url"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { type: { type: "string", const: "continue_conversation" }, context: { type: "string" } },
      required: ["type"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        type: { type: "string" },
        params: { type: "object", propertyNames: { type: "string" }, additionalProperties: {} },
      },
      required: ["type"],
      additionalProperties: false,
    },
  ],
};

const ENTITY_LIST_ROW_SCHEMA = {
  type: "object",
  properties: {
    left: { type: "string" },
    right: { type: "string" },
    rightVariant: { type: "string", enum: ["text", "number"], default: "text" },
  },
  required: ["left", "right", "rightVariant"],
  additionalProperties: false,
};

const ALLOWED_COMPONENT_NAMES = ALLOWED_COMPONENT_GROUPS.flatMap((group) => group.components);

export const ASK_OPENUI_JSON_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object" as const,
  properties: Object.fromEntries(ALLOWED_COMPONENT_NAMES.map((name) => [name, { $ref: `#/$defs/${name}` }])),
  required: ALLOWED_COMPONENT_NAMES,
  additionalProperties: false as const,
  $defs: {
    ActionExpression: ACTION_EXPRESSION_DEF,
    Stack: {
      type: "object",
      properties: { children: { type: "array", items: {} }, ...FLEX_PROPERTIES },
      required: ["children"],
      additionalProperties: false,
    },
    Tabs: {
      type: "object",
      properties: { items: { type: "array", items: { $ref: "#/$defs/TabItem" } } },
      required: ["items"],
      additionalProperties: false,
    },
    TabItem: {
      type: "object",
      properties: { value: { type: "string" }, trigger: { type: "string" }, content: { type: "array", items: {} } },
      required: ["value", "trigger", "content"],
      additionalProperties: false,
    },
    Accordion: {
      type: "object",
      properties: { items: { type: "array", items: { $ref: "#/$defs/AccordionItem" } } },
      required: ["items"],
      additionalProperties: false,
    },
    AccordionItem: {
      type: "object",
      properties: { value: { type: "string" }, trigger: { type: "string" }, content: { type: "array", items: {} } },
      required: ["value", "trigger", "content"],
      additionalProperties: false,
    },
    Steps: {
      type: "object",
      properties: { items: { type: "array", items: { $ref: "#/$defs/StepsItem" } } },
      required: ["items"],
      additionalProperties: false,
    },
    StepsItem: {
      type: "object",
      properties: { title: { type: "string" }, details: { type: "string" } },
      required: ["title", "details"],
      additionalProperties: false,
    },
    Separator: {
      type: "object",
      properties: { orientation: { type: "string", enum: ["horizontal", "vertical"] }, decorative: { type: "boolean" } },
      required: [],
      additionalProperties: false,
    },
    Card: {
      type: "object",
      properties: {
        children: { type: "array", items: {} },
        variant: { type: "string", enum: ["card", "sunk", "clear"] },
        ...FLEX_PROPERTIES,
      },
      required: ["children"],
      additionalProperties: false,
    },
    CardHeader: {
      type: "object",
      properties: { title: { type: "string" }, subtitle: { type: "string" } },
      required: [],
      additionalProperties: false,
    },
    TextContent: {
      type: "object",
      properties: {
        text: { type: "string" },
        size: { type: "string", enum: ["small", "default", "large", "small-heavy", "large-heavy"] },
      },
      required: ["text"],
      additionalProperties: false,
    },
    MarkDownRenderer: {
      type: "object",
      properties: { textMarkdown: { type: "string" }, variant: { type: "string", enum: ["clear", "card", "sunk"] } },
      required: ["textMarkdown"],
      additionalProperties: false,
    },
    Callout: {
      type: "object",
      properties: {
        variant: { type: "string", enum: ["info", "warning", "error", "success", "neutral"] },
        title: { type: "string" },
        description: { type: "string" },
        visible: { type: "boolean" },
      },
      required: ["variant", "title", "description"],
      additionalProperties: false,
    },
    TextCallout: {
      type: "object",
      properties: {
        variant: { type: "string", enum: ["neutral", "info", "warning", "success", "danger"] },
        title: { type: "string" },
        description: { type: "string" },
      },
      required: [],
      additionalProperties: false,
    },
    CodeBlock: {
      type: "object",
      properties: { language: { type: "string" }, codeString: { type: "string" } },
      required: ["language", "codeString"],
      additionalProperties: false,
    },
    InlineHeader: {
      type: "object",
      properties: { heading: { type: "string" }, description: { type: "string" } },
      required: ["heading"],
      additionalProperties: false,
    },
    Table: {
      type: "object",
      properties: { columns: { type: "array", items: { $ref: "#/$defs/Col" } } },
      required: ["columns"],
      additionalProperties: false,
    },
    Col: {
      type: "object",
      properties: { label: { type: "string" }, data: {}, type: { type: "string", enum: ["string", "number", "action"] } },
      required: ["label", "data"],
      additionalProperties: false,
    },
    Button: {
      type: "object",
      properties: {
        label: { type: "string" },
        action: { $ref: "#/$defs/ActionExpression" },
        variant: { type: "string", enum: ["primary", "secondary", "tertiary"] },
        type: { type: "string", enum: ["normal", "destructive"] },
        size: { type: "string", enum: ["extra-small", "small", "medium", "large"] },
      },
      required: ["label"],
      additionalProperties: false,
    },
    Buttons: {
      type: "object",
      properties: {
        buttons: { type: "array", items: { $ref: "#/$defs/Button" } },
        direction: { type: "string", enum: ["row", "column"] },
      },
      required: ["buttons"],
      additionalProperties: false,
    },
    IconButton: {
      type: "object",
      properties: {
        name: { type: "string" },
        icon: { $ref: "#/$defs/Icon" },
        action: { $ref: "#/$defs/ActionExpression" },
        variant: { type: "string", enum: ["primary", "secondary", "tertiary"] },
        size: { type: "string", enum: ["extra-small", "small", "medium", "large"] },
        shape: { type: "string", enum: ["square", "circle"] },
      },
      required: ["name", "icon"],
      additionalProperties: false,
    },
    TagBlock: {
      type: "object",
      properties: {
        tags: { type: "array", items: { type: "string" } },
        size: { type: "string", enum: ["sm", "md", "lg"] },
      },
      required: ["tags"],
      additionalProperties: false,
    },
    Tag: {
      type: "object",
      properties: {
        text: { type: "string" },
        icon: { $ref: "#/$defs/Icon" },
        size: { type: "string", enum: ["sm", "md", "lg"] },
        variant: { type: "string", enum: ["neutral", "info", "success", "warning", "danger"] },
      },
      required: ["text"],
      additionalProperties: false,
    },
    Icon: {
      type: "object",
      properties: { name: { type: "string" }, category: { type: "string" } },
      required: ["name"],
      additionalProperties: false,
    },
    EntityList: {
      type: "object",
      properties: {
        rows: { type: "array", items: ENTITY_LIST_ROW_SCHEMA, default: [] },
        size: { type: "string", enum: ["small", "default"], default: "default" },
        header: ENTITY_LIST_ROW_SCHEMA,
        footer: ENTITY_LIST_ROW_SCHEMA,
      },
      required: ["rows", "size"],
      additionalProperties: false,
    },
  },
};
