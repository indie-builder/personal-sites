"use client";
/* eslint-disable shadcn/no-unknown-classes -- 复用 @openuidev/react-ui/components.css 提供的 openui-* 样式类，非 Tailwind 工具类 */

import {
  ACTION_STEPS,
  useFormName,
  useFormValidation,
  useIsQueryLoading,
  useIsStreaming,
  useTriggerAction,
  type ActionPlan,
  type ComponentRenderProps,
} from "@openuidev/react-lang";
import clsx from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";

import {
  BUTTON_VARIANT_MAP,
  StaticOpenUIIcon,
  asArray,
  type ElementWithProps,
  type IconProps,
} from "@/components/ask-openui-primitives";

const TABLE_PAGE_SIZE = 10;

type ColProps = { label?: string; data?: unknown };
type EntityListRow = { left: string; right: string; rightVariant?: "text" | "number" };

export const TableComponent = ({
  props,
  renderNode,
}: ComponentRenderProps<{ columns?: ElementWithProps<ColProps>[] }>) => {
  const isQueryLoading = useIsQueryLoading();
  const [currentPage, setCurrentPage] = useState(0);
  const columns = props.columns ?? [];
  const colDefs = columns
    .filter((column) => column != null && column.props)
    .map((column) => ({
      label: column.props.label ?? "",
      data: asArray(column.props.data),
    }));
  const rowCount = colDefs.length > 0 ? Math.max(...colDefs.map((col) => col.data.length), 0) : 0;

  if (isQueryLoading && rowCount === 0) return null;
  if (!colDefs.length) return null;

  const totalPages = Math.ceil(rowCount / TABLE_PAGE_SIZE);
  const safePage = Math.min(currentPage, Math.max(0, totalPages - 1));
  const startRow = safePage * TABLE_PAGE_SIZE;
  const endRow = Math.min(startRow + TABLE_PAGE_SIZE, rowCount);
  const visibleRowCount = endRow - startRow;

  return (
    <div>
      <div className="openui-scrollable-table-wrapper">
        <div className="openui-scrollable-table-scroll-container">
          <div className="openui-table-container">
            <table className="openui-table">
              <thead className="openui-table-header">
                <tr className="openui-table-row">
                  {colDefs.map((col, index) => (
                    <th className="openui-table-head" key={index}>
                      <span className="openui-table-head-label">{col.label}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="openui-table-body">
                {Array.from({ length: visibleRowCount }, (_, rowOffset) => {
                  const rowIndex = startRow + rowOffset;
                  return (
                    <tr className="openui-table-row" key={rowIndex}>
                      {colDefs.map((col, colIndex) => {
                        const cell = col.data[rowIndex];
                        return (
                          <td className="openui-table-cell" key={colIndex}>
                            {typeof cell === "object" && cell !== null ? renderNode(cell) : String(cell ?? "")}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      {totalPages > 1 ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: "8px",
            paddingTop: "8px",
          }}
        >
          <button
            aria-label="Previous page"
            className="openui-icon-button openui-icon-button-secondary openui-icon-button-small openui-icon-button-square"
            disabled={safePage === 0}
            onClick={() => setCurrentPage((page) => Math.max(0, page - 1))}
            type="button"
          >
            <span className="openui-icon-button-icon"><ChevronLeft aria-hidden="true" size={16} /></span>
          </button>
          <span style={{ fontSize: "13px", color: "var(--muted)" }}>
            {safePage + 1} / {totalPages}
          </span>
          <button
            aria-label="Next page"
            className="openui-icon-button openui-icon-button-secondary openui-icon-button-small openui-icon-button-square"
            disabled={safePage >= totalPages - 1}
            onClick={() => setCurrentPage((page) => Math.min(totalPages - 1, page + 1))}
            type="button"
          >
            <span className="openui-icon-button-icon"><ChevronRight aria-hidden="true" size={16} /></span>
          </button>
        </div>
      ) : null}
    </div>
  );
};

export const ButtonComponent = ({
  props,
}: ComponentRenderProps<{
  label: string;
  action?: ActionPlan;
  variant?: string;
  type?: "normal" | "destructive";
  size?: "extra-small" | "small" | "medium" | "large";
}>) => {
  const triggerAction = useTriggerAction();
  const formName = useFormName();
  const isStreaming = useIsStreaming();
  const formValidation = useFormValidation();
  const label = props.label;
  const variant = (props.variant && BUTTON_VARIANT_MAP[props.variant]) || "primary";
  const size = props.size || "medium";
  const destructive = props.type === "destructive";

  return (
    <button
      className={clsx(
        "openui-button-base",
        destructive ? `openui-button-base-destructive-${variant}` : `openui-button-base-${variant}`,
        `openui-button-base-${size}`,
      )}
      disabled={isStreaming}
      onClick={() => {
        const action = props.action;
        if (formValidation && variant === "primary") {
          if (action?.steps) {
            const needsValidation = action.steps.some(
              (step) =>
                step.type === ACTION_STEPS.ToAssistant ||
                step.type === "custom_action" ||
                (step.type === ACTION_STEPS.Run && step.refType === "mutation"),
            );
            if (needsValidation && !formValidation.validateForm()) return;
          } else if (!formValidation.validateForm()) {
            return;
          }
        }
        triggerAction(label, formName, action);
      }}
      type="button"
    >
      {label}
    </button>
  );
};

export const ButtonsComponent = ({
  props,
  renderNode,
}: ComponentRenderProps<{ buttons?: unknown[]; direction?: "row" | "column" }>) => (
  <div className={clsx("openui-buttons", props.direction === "column" ? "openui-buttons-vertical" : "openui-buttons-horizontal")}>
    {renderNode(props.buttons)}
  </div>
);

export const IconButtonComponent = ({
  props,
}: ComponentRenderProps<{
  name: string;
  icon?: ElementWithProps<IconProps>;
  action?: ActionPlan;
  variant?: "primary" | "secondary" | "tertiary";
  size?: "extra-small" | "small" | "medium" | "large";
  shape?: "square" | "circle";
}>) => {
  const triggerAction = useTriggerAction();
  const formName = useFormName();
  const isStreaming = useIsStreaming();
  const variant = props.variant ?? "secondary";
  const size = props.size ?? "medium";
  const shape = props.shape ?? "square";

  return (
    <button
      aria-label={props.name}
      className={clsx(
        "openui-icon-button",
        `openui-icon-button-${variant}`,
        `openui-icon-button-${size}`,
        `openui-icon-button-${shape}`,
      )}
      disabled={isStreaming}
      onClick={() => triggerAction(props.name, formName, props.action)}
      type="button"
    >
      <span className="openui-icon-button-icon">
        <StaticOpenUIIcon category={props.icon?.props?.category} name={props.icon?.props?.name} />
      </span>
    </button>
  );
};

export const TagBlockComponent = ({ props }: ComponentRenderProps<{ tags?: string[]; size?: "sm" | "md" | "lg" }>) => {
  const size = props.size ?? "md";
  return (
    <div className="openui-tag-block">
      {asArray(props.tags).map((tag, index) => (
        <div className={clsx("openui-tag", `openui-tag-${size}`, "openui-tag-neutral")} key={index}>
          <span className="openui-tag-text">{tag}</span>
        </div>
      ))}
    </div>
  );
};

export const TagComponent = ({
  props,
}: ComponentRenderProps<{
  text: string;
  icon?: ElementWithProps<IconProps>;
  size?: "sm" | "md" | "lg";
  variant?: "neutral" | "info" | "success" | "warning" | "danger";
}>) => {
  const size = props.size ?? "md";
  const variant = props.variant ?? "neutral";
  return (
    <div className={clsx("openui-tag", `openui-tag-${size}`, `openui-tag-${variant}`)}>
      {props.icon?.props?.name ? (
        <span className="openui-tag-icon">
          <StaticOpenUIIcon category={props.icon.props.category} name={props.icon.props.name} />
        </span>
      ) : null}
      <span className="openui-tag-text">{props.text}</span>
    </div>
  );
};

export const IconComponent = ({ props }: ComponentRenderProps<IconProps>) =>
  props.name ? <StaticOpenUIIcon category={props.category} name={props.name} /> : null;

function EntityListRowView({ row, rowType }: { row: EntityListRow; rowType: "header" | "body" | "footer" }) {
  const rightVariant = row.rightVariant ?? "text";
  return (
    <div className={clsx("openui-entity-list__row", `openui-entity-list__row--${rowType}`)}>
      <span className={clsx("openui-entity-list__cell-left", `openui-entity-list__cell-left--${rowType}`)}>
        {row.left}
      </span>
      <span
        className={clsx(
          "openui-entity-list__cell-right",
          `openui-entity-list__cell-right--${rightVariant}`,
          `openui-entity-list__cell-right--${rowType}`,
        )}
      >
        {row.right}
      </span>
    </div>
  );
}

export const EntityListComponent = ({
  props,
}: ComponentRenderProps<{
  rows?: EntityListRow[];
  size?: "small" | "default";
  header?: EntityListRow;
  footer?: EntityListRow;
}>) => {
  const size = props.size ?? "default";
  const showHeaderFooter = size === "default";
  return (
    <div className={clsx("openui-entity-list", `openui-entity-list--${size}`)}>
      {showHeaderFooter && props.header ? <EntityListRowView row={props.header} rowType="header" /> : null}
      {asArray(props.rows).map((row, index) => (
        <EntityListRowView key={index} row={row} rowType="body" />
      ))}
      {showHeaderFooter && props.footer ? <EntityListRowView row={props.footer} rowType="footer" /> : null}
    </div>
  );
};

export const NullComponent = () => null;
