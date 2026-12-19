"use client";
/* eslint-disable shadcn/no-unknown-classes -- 复用 @openuidev/react-ui/components.css 提供的 openui-* 样式类，非 Tailwind 工具类 */

import { useIsStreaming, useStateField, type ComponentRenderProps } from "@openuidev/react-lang";
import clsx from "clsx";
import { ChevronDown } from "lucide-react";
import { Accordion as RadixAccordion, Separator as RadixSeparator, Tabs as RadixTabs } from "radix-ui";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import {
  ALIGN_MAP,
  BODY_SIZE_VARS,
  CALLOUT_VARIANT_MAP,
  GAP_MAP,
  JUSTIFY_MAP,
  OpenUICodeBlockView,
  OpenUIMarkdownView,
  type ElementWithProps,
  type FlexProps,
} from "@/components/ask-openui-primitives";

type TabItemProps = { value: string; trigger: string; content: unknown[] };
type AccordionItemProps = { value: string; trigger: string; content: unknown[] };
type StepsItemProps = { title: string; details: unknown };

export const StackComponent = ({ props, renderNode }: ComponentRenderProps<FlexProps & { children?: unknown[] }>) => {
  const justify = props.wrap && props.justify === "between" ? "start" : props.justify;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: props.direction ?? "column",
        gap: GAP_MAP[props.gap || "m"] || GAP_MAP.m,
        alignItems: props.align ? ALIGN_MAP[props.align] : undefined,
        justifyContent: justify ? JUSTIFY_MAP[justify] : undefined,
        flexWrap: props.wrap ? "wrap" : undefined,
      }}
    >
      {renderNode(props.children)}
    </div>
  );
};

export const TabsComponent = ({
  props,
  renderNode,
}: ComponentRenderProps<{ items?: ElementWithProps<TabItemProps>[] }>) => {
  const items = (props.items ?? []).filter((item) => item?.props?.value != null);
  const [selectedTab, setSelectedTab] = useState<string | null>(null);

  if (!items.length) return null;
  const activeTab =
    selectedTab && items.some((item) => item.props.value === selectedTab)
      ? selectedTab
      : (items[0]?.props.value ?? "");

  return (
    <RadixTabs.Root className="openui-tabs openui-tabs-clear" value={activeTab} onValueChange={setSelectedTab}>
      <div className="openui-tabs-list-container">
        <RadixTabs.List className="openui-tabs-list openui-tabs-list--title">
          {items.map((item) => (
            <RadixTabs.Trigger className="openui-tabs-trigger" key={item.props.value} value={item.props.value}>
              <span className="openui-tabs-trigger-content">
                <span className="openui-tabs-trigger-text">{item.props.trigger}</span>
              </span>
            </RadixTabs.Trigger>
          ))}
        </RadixTabs.List>
      </div>
      {items.map((item) => (
        <RadixTabs.Content className="openui-tabs-content" key={item.props.value} value={item.props.value}>
          <div className="openui-tabs-content-inner">{renderNode(item.props.content)}</div>
        </RadixTabs.Content>
      ))}
    </RadixTabs.Root>
  );
};

export const AccordionComponent = ({
  props,
  renderNode,
}: ComponentRenderProps<{ items?: ElementWithProps<AccordionItemProps>[] }>) => {
  const items = props.items ?? [];
  const isStreaming = useIsStreaming();
  const [selectedItem, setSelectedItem] = useState<string | null>(null);

  if (!items.length) return null;
  const openItem =
    selectedItem !== null
      ? selectedItem
      : isStreaming
        ? (items.at(-1)?.props.value ?? "")
        : (items[0]?.props.value ?? "");

  return (
    <RadixAccordion.Root
      className="openui-accordion openui-accordion-clear"
      collapsible
      onValueChange={setSelectedItem}
      type="single"
      value={openItem}
    >
      {items.map((item) => (
        <RadixAccordion.Item className="openui-accordion-item" key={item.props.value} value={item.props.value}>
          <RadixAccordion.Header className="openui-accordion-header">
            <RadixAccordion.Trigger className="openui-accordion-trigger">
              <span className="openui-accordion-trigger-content">{item.props.trigger}</span>
              <ChevronDown aria-hidden="true" className="openui-accordion-trigger-icon" size={16} />
            </RadixAccordion.Trigger>
          </RadixAccordion.Header>
          <RadixAccordion.Content className="openui-accordion-content">
            <div className="openui-accordion-content-wrapper">{renderNode(item.props.content)}</div>
          </RadixAccordion.Content>
        </RadixAccordion.Item>
      ))}
    </RadixAccordion.Root>
  );
};

export const StepsComponent = ({
  props,
  renderNode,
}: ComponentRenderProps<{ items?: ElementWithProps<StepsItemProps>[] }>) => {
  const items = props.items ?? [];
  return (
    <div className="openui-steps-container">
      <div className="openui-steps">
        {items.map((item, index) => {
          const details = item.props.details;
          const detailsContent: ReactNode =
            typeof details === "string" ? <OpenUIMarkdownView textMarkdown={details} /> : renderNode(details);
          return (
            <div className="openui-step-item" key={index}>
              <div className="openui-step-connector">
                <div className="openui-step-number">
                  <span className="openui-step-number-inner">{index + 1}</span>
                </div>
                {index < items.length - 1 ? <div className="openui-connector-line" /> : null}
              </div>
              <div className="openui-step-content">
                <div className="openui-step-title">{item.props.title}</div>
                <div className="openui-step-details">{detailsContent}</div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const SeparatorComponent = ({
  props,
}: ComponentRenderProps<{ orientation?: "horizontal" | "vertical"; decorative?: boolean }>) => (
  <RadixSeparator.Root
    className="openui-separator"
    decorative={props.decorative}
    orientation={props.orientation}
  />
);

export const CardComponent = ({
  props,
  renderNode,
}: ComponentRenderProps<FlexProps & { children?: unknown[]; variant?: "card" | "sunk" | "clear" }>) => {
  const variant = props.variant ?? "card";
  return (
    <div
      className={clsx("openui-card", `openui-card-${variant}`, "openui-card-full")}
      style={{
        flex: 1,
        minWidth: 0,
        display: "flex",
        flexDirection: props.direction || "column",
        flexWrap: props.wrap ? "wrap" : "nowrap",
        gap: GAP_MAP[props.gap || "m"] || GAP_MAP.m,
        alignItems: ALIGN_MAP[props.align || "stretch"] || "stretch",
        justifyContent: JUSTIFY_MAP[props.justify || "start"] || "flex-start",
      }}
    >
      {renderNode(props.children)}
    </div>
  );
};

export const CardHeaderComponent = ({ props }: ComponentRenderProps<{ title?: string; subtitle?: string }>) => (
  <div className="openui-header">
    {props.title ? (
      <div className="openui-header-top">
        <div className="openui-header-top-left">{props.title}</div>
      </div>
    ) : null}
    {props.subtitle ? <div className="openui-header-bottom">{props.subtitle}</div> : null}
  </div>
);

export const TextContentComponent = ({ props }: ComponentRenderProps<{ text?: string; size?: string }>) => {
  const size = props.size ?? "default";
  const varName = BODY_SIZE_VARS[size] ?? BODY_SIZE_VARS.default;
  const style =
    size === "default"
      ? undefined
      : ({
          "--openui-text-body-default": `var(${varName})`,
          "--openui-text-body-default-letter-spacing": `var(${varName}-letter-spacing)`,
        } as CSSProperties);
  const text = props.text == null ? "" : String(props.text);
  return (
    <div style={style}>
      <div className="openui-text-content">
        <OpenUIMarkdownView className="openui-text-content-markdown" enableMath textMarkdown={text} />
      </div>
    </div>
  );
};

export const MarkDownRendererComponent = ({
  props,
}: ComponentRenderProps<{ textMarkdown: string; variant?: "clear" | "card" | "sunk" }>) => (
  <OpenUIMarkdownView textMarkdown={props.textMarkdown} variant={props.variant} />
);

export const CalloutComponent = ({
  props,
}: ComponentRenderProps<{ variant: string; title: string; description: string; visible?: unknown }>) => {
  const field = useStateField("visible", props.visible);
  const hasVisibleBinding = field.isReactive;
  const isVisible = hasVisibleBinding ? field.value === true || field.value === "true" : true;

  useEffect(() => {
    if (!hasVisibleBinding || !isVisible) return;
    const timer = setTimeout(() => {
      field.setValue(false);
    }, 3000);
    return () => clearTimeout(timer);
  }, [hasVisibleBinding, isVisible, field]);

  if (!isVisible) return null;
  const variant = CALLOUT_VARIANT_MAP[props.variant] || "info";
  return (
    <div className={clsx("openui-callout", `openui-callout-${variant}`, { "openui-callout-autodismiss": hasVisibleBinding })}>
      <div className="openui-callout-title">{props.title}</div>
      <div className="openui-callout-description">
        <OpenUIMarkdownView textMarkdown={props.description} />
      </div>
    </div>
  );
};

export const TextCalloutComponent = ({
  props,
}: ComponentRenderProps<{
  variant?: "neutral" | "info" | "warning" | "success" | "danger";
  title?: string;
  description?: string;
}>) => {
  const variant = props.variant ?? "neutral";
  return (
    <div className={clsx("openui-text-callout", `openui-text-callout-${variant}`)}>
      <div className="openui-text-callout-content">
        {props.title ? <div className="openui-text-callout-content-title">{props.title}</div> : null}
        {props.description ? <div className="openui-text-callout-content-description">{props.description}</div> : null}
      </div>
    </div>
  );
};

export const CodeBlockComponent = ({ props }: ComponentRenderProps<{ language: string; codeString: string }>) => (
  <OpenUICodeBlockView codeString={props.codeString} language={props.language} />
);

export const InlineHeaderComponent = ({ props }: ComponentRenderProps<{ heading: string; description?: string }>) => (
  <div className="openui-inline-header">
    <div className="openui-inline-header-heading">{props.heading}</div>
    {props.description ? <div className="openui-inline-header-description">{props.description}</div> : null}
  </div>
);
