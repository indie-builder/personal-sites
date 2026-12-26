"use client";

import { ArrowUpRight } from "lucide-react";
import { useMemo, useRef, type KeyboardEvent } from "react";

import type { ArchiveAtlasData, ArchiveAtlasMonth } from "@/lib/archive-atlas-types";

import styles from "./archive-atlas.module.css";

const RULER_COL_WIDTH = 48;
const RULER_MAX_DOTS = 14;
const RULER_DOT_STEP = 10;
const RULER_TOP_PAD = 14;
const RULER_BASELINE_Y = RULER_TOP_PAD + RULER_MAX_DOTS * RULER_DOT_STEP + 6;
const RULER_HEIGHT = RULER_BASELINE_Y + 28;
const MATRIX_MONTH_LIMIT = 18;
const RULER_GUIDE_LEVELS = [0.25, 0.5, 0.75, 1] as const;

export function formatNumber(value: number): string {
  return value.toLocaleString("zh-CN");
}

function shortMonthLabel(month: string): string {
  return month.slice(2);
}

function dotCountForMonth(total: number, maxTotal: number): number {
  if (total <= 0 || maxTotal <= 0) return 0;
  return Math.max(1, Math.round(Math.sqrt(total / maxTotal) * RULER_MAX_DOTS));
}

type AtlasRulerSectionProps = {
  activeIndex: number;
  activeMonth: ArchiveAtlasMonth | null;
  months: ArchiveAtlasMonth[];
  onActiveIndexChange: (index: number) => void;
  onSelectMonth: (month: string) => void;
};

export function AtlasRulerSection({
  activeIndex,
  activeMonth,
  months,
  onActiveIndexChange,
  onSelectMonth,
}: AtlasRulerSectionProps) {
  const rulerButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const maxMonthTotal = useMemo(
    () => months.reduce((max, item) => Math.max(max, item.total), 0),
    [months],
  );

  const handleRulerKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (months.length === 0) return;
    let nextIndex: number | null = null;
    if (event.key === "ArrowLeft") nextIndex = Math.max(0, index - 1);
    else if (event.key === "ArrowRight") nextIndex = Math.min(months.length - 1, index + 1);
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = months.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    onActiveIndexChange(nextIndex);
    rulerButtonRefs.current[nextIndex]?.focus();
  };

  const rulerWidth = Math.max(months.length * RULER_COL_WIDTH, RULER_COL_WIDTH);
  const activeColumnLeft = activeIndex * RULER_COL_WIDTH;
  const activeCenterX = activeColumnLeft + RULER_COL_WIDTH / 2;

  return (
    <section aria-label="月度密度标尺" className={styles.section}>
      <div className={styles.sectionHeader}>
        <h2 className={styles.sectionTitle}>月度密度</h2>
        <span className={styles.sectionHint}>左右方向键移动游标，回车按月筛选每日关注</span>
      </div>

      {months.length === 0 ? (
        <p className={styles.emptyText}>暂无可展示的月份记录。</p>
      ) : (
        <>
          <div className={styles.scrollRegion}>
            <div className={styles.rulerTrack} style={{ width: rulerWidth }}>
              <svg
                aria-hidden="true"
                className={styles.rulerSvg}
                height={RULER_HEIGHT}
                viewBox={`0 0 ${rulerWidth} ${RULER_HEIGHT}`}
                width={rulerWidth}
              >
                <rect
                  fill="var(--surface-tint, #f8f8f9)"
                  height={RULER_BASELINE_Y - 2}
                  width={RULER_COL_WIDTH}
                  x={activeColumnLeft}
                  y={2}
                />
                {RULER_GUIDE_LEVELS.map((level) => {
                  const guideY = RULER_BASELINE_Y - Math.round(level * RULER_MAX_DOTS * RULER_DOT_STEP);
                  return (
                    <line
                      key={level}
                      stroke="var(--line-subtle, #f0f0f2)"
                      strokeDasharray={level === 1 ? undefined : "2 3"}
                      strokeWidth="1"
                      x1={0}
                      x2={rulerWidth}
                      y1={guideY}
                      y2={guideY}
                    />
                  );
                })}
                <line
                  stroke="var(--line-strong, #c8c8cc)"
                  strokeWidth="1"
                  x1={0}
                  x2={rulerWidth}
                  y1={RULER_BASELINE_Y}
                  y2={RULER_BASELINE_Y}
                />
                <line
                  stroke="var(--ink-strong, #111113)"
                  strokeOpacity="0.22"
                  strokeWidth="1"
                  x1={activeCenterX}
                  x2={activeCenterX}
                  y1={4}
                  y2={RULER_BASELINE_Y}
                />
                {months.map((entry, colIndex) => {
                  const centerX = colIndex * RULER_COL_WIDTH + RULER_COL_WIDTH / 2;
                  const isActive = colIndex === activeIndex;
                  const dots = dotCountForMonth(entry.total, maxMonthTotal);
                  return (
                    <g key={entry.month}>
                      <line
                        stroke={isActive ? "var(--ink-strong, #111113)" : "var(--quiet, #6e6e73)"}
                        strokeOpacity={isActive ? 1 : 0.45}
                        strokeWidth={isActive ? "1.5" : "1"}
                        x1={centerX}
                        x2={centerX}
                        y1={RULER_BASELINE_Y}
                        y2={RULER_BASELINE_Y + (isActive ? 7 : 4)}
                      />
                      {Array.from({ length: dots }, (_, dotIndex) => {
                        const y = RULER_BASELINE_Y - 6 - dotIndex * RULER_DOT_STEP;
                        const ratio = (dotIndex + 1) / RULER_MAX_DOTS;
                        const isPeak = isActive && dotIndex === dots - 1;
                        const opacity = isActive
                          ? Math.min(1, 0.5 + ratio * 0.5)
                          : Math.min(0.68, 0.16 + ratio * 0.52);
                        return (
                          <g key={dotIndex}>
                            {isPeak ? (
                              <circle
                                cx={centerX}
                                cy={y}
                                fill="none"
                                r={5.4}
                                stroke="var(--ink-strong, #111113)"
                                strokeOpacity={0.35}
                                strokeWidth="1"
                              />
                            ) : null}
                            <circle
                              cx={centerX}
                              cy={y}
                              fill={isActive ? "var(--ink-strong, #111113)" : "var(--ink, #1c1c1e)"}
                              fillOpacity={opacity}
                              r={isActive ? 3.3 : 2.5}
                            />
                          </g>
                        );
                      })}
                      <text
                        fill={isActive ? "var(--ink-strong, #111113)" : "var(--quiet, #6e6e73)"}
                        fontFamily='var(--font-mono, "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)'
                        fontSize="10"
                        fontWeight={isActive ? 680 : 450}
                        textAnchor="middle"
                        x={centerX}
                        y={RULER_HEIGHT - 8}
                      >
                        {shortMonthLabel(entry.month)}
                      </text>
                    </g>
                  );
                })}
              </svg>

              <div aria-label="月份列选择" className={styles.rulerHitLayer} role="group">
                {months.map((entry, colIndex) => {
                  const isActive = colIndex === activeIndex;
                  return (
                    <button
                      aria-label={`${entry.month}，共 ${entry.total} 条记录，点击浏览该月每日关注`}
                      className={styles.rulerColumnButton}
                      data-active={isActive ? "true" : undefined}
                      key={entry.month}
                      onClick={() => onSelectMonth(entry.month)}
                      onFocus={() => onActiveIndexChange(colIndex)}
                      onKeyDown={(event) => handleRulerKeyDown(event, colIndex)}
                      onMouseEnter={() => onActiveIndexChange(colIndex)}
                      ref={(node) => {
                        rulerButtonRefs.current[colIndex] = node;
                      }}
                      style={{ width: RULER_COL_WIDTH }}
                      type="button"
                    />
                  );
                })}
              </div>
            </div>
          </div>

          {activeMonth ? (
            <div aria-live="polite" className={styles.caliperBar}>
              <div className={styles.caliperTop}>
                <div className={styles.caliperHeadline}>
                  <span className={styles.caliperMonth}>{activeMonth.month}</span>
                  <span className={styles.caliperTotal}>{formatNumber(activeMonth.total)} 条</span>
                </div>
                <button
                  className={styles.jumpButton}
                  onClick={() => onSelectMonth(activeMonth.month)}
                  type="button"
                >
                  <span>浏览该月</span>
                  <ArrowUpRight aria-hidden="true" size={14} strokeWidth={1.75} />
                </button>
              </div>
              <div className={styles.caliperStats}>
                <span>
                  每日关注 <strong className={styles.caliperStatValue}>{formatNumber(activeMonth.curation)}</strong>
                </span>
                <span>
                  设计 <strong className={styles.caliperStatValue}>{formatNumber(activeMonth.design)}</strong>
                </span>
                <span>
                  提示词 <strong className={styles.caliperStatValue}>{formatNumber(activeMonth.prompts)}</strong>
                </span>
                <span>
                  抖音 <strong className={styles.caliperStatValue}>{formatNumber(activeMonth.douyin)}</strong>
                </span>
                <span>
                  每日动态 <strong className={styles.caliperStatValue}>{formatNumber(activeMonth.aiNews)}</strong>
                </span>
              </div>
              {activeMonth.topTags.length > 0 ? (
                <div className={styles.caliperTags}>
                  {activeMonth.topTags.map((tagItem) => (
                    <span className={styles.caliperTagItem} key={tagItem.tag}>
                      <span>{tagItem.tag}</span>
                      <span className={styles.caliperTagCount}>{tagItem.count}</span>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

type AtlasMatrixSectionProps = {
  activeMonth: string | null;
  matrix: ArchiveAtlasData["matrix"];
  months: ArchiveAtlasMonth[];
  onActiveIndexChange: (index: number) => void;
  onSelectTagMonth: (tag: string, month: string) => void;
  topTags: ArchiveAtlasData["topTags"];
};

export function AtlasMatrixSection({
  activeMonth,
  matrix,
  months,
  onActiveIndexChange,
  onSelectTagMonth,
  topTags,
}: AtlasMatrixSectionProps) {
  const matrixMonths = useMemo(() => months.slice(-MATRIX_MONTH_LIMIT), [months]);

  const maxCellCount = useMemo(() => {
    let max = 0;
    for (const tag of topTags) {
      const row = matrix[tag];
      if (!row) continue;
      for (const entry of matrixMonths) {
        const count = row[entry.month] ?? 0;
        if (count > max) max = count;
      }
    }
    return max;
  }, [matrix, matrixMonths, topTags]);

  return (
    <section aria-label="主题与月份矩阵" className={styles.section}>
      <div className={styles.sectionHeader}>
        <h2 className={styles.sectionTitle}>主题 × 月份</h2>
        <span className={styles.sectionHint}>
          点击圆点按主题与月份筛选{months.length > MATRIX_MONTH_LIMIT ? `（最近 ${MATRIX_MONTH_LIMIT} 个月）` : ""}
        </span>
      </div>

      {topTags.length === 0 || matrixMonths.length === 0 ? (
        <p className={styles.emptyText}>暂无主题矩阵数据。</p>
      ) : (
        <div className={styles.scrollRegion}>
          <table className={styles.matrixTable}>
            <thead>
              <tr>
                <th className={styles.matrixCorner} scope="col">
                  主题
                </th>
                {matrixMonths.map((entry) => (
                  <th
                    className={styles.matrixMonthHead}
                    data-active={activeMonth === entry.month ? "true" : undefined}
                    key={entry.month}
                    scope="col"
                  >
                    {shortMonthLabel(entry.month)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {topTags.map((tag) => (
                <tr key={tag}>
                  <th className={styles.matrixRowHead} scope="row">
                    {tag}
                  </th>
                  {matrixMonths.map((entry) => {
                    const count = matrix[tag]?.[entry.month] ?? 0;
                    const isColumnActive = activeMonth === entry.month;
                    if (count <= 0 || maxCellCount <= 0) {
                      return (
                        <td
                          aria-label={`${tag}，${entry.month}，无记录`}
                          className={styles.matrixCell}
                          data-active={isColumnActive ? "true" : undefined}
                          key={entry.month}
                        >
                          <span aria-hidden="true" className={styles.matrixEmptyDot}>
                            <svg className={styles.matrixSvg} height={22} viewBox="0 0 22 22" width={22}>
                              <circle cx={11} cy={11} fill="var(--ink, #1c1c1e)" fillOpacity={0.14} r={1} />
                            </svg>
                          </span>
                        </td>
                      );
                    }
                    const ratio = Math.sqrt(count / maxCellCount);
                    const radius = 2.6 + ratio * 5.8;
                    const opacity = isColumnActive ? Math.min(1, 0.36 + ratio * 0.64) : 0.22 + ratio * 0.72;
                    return (
                      <td
                        className={styles.matrixCell}
                        data-active={isColumnActive ? "true" : undefined}
                        key={entry.month}
                      >
                        <button
                          aria-label={`${tag}，${entry.month}，${count} 条，点击筛选`}
                          className={styles.matrixCellButton}
                          onClick={() => onSelectTagMonth(tag, entry.month)}
                          onFocus={() => {
                            const index = months.findIndex((item) => item.month === entry.month);
                            if (index >= 0) onActiveIndexChange(index);
                          }}
                          onMouseEnter={() => {
                            const index = months.findIndex((item) => item.month === entry.month);
                            if (index >= 0) onActiveIndexChange(index);
                          }}
                          title={`${tag} · ${entry.month}：${count} 条`}
                          type="button"
                        >
                          <svg
                            aria-hidden="true"
                            className={styles.matrixSvg}
                            height={22}
                            viewBox="0 0 22 22"
                            width={22}
                          >
                            <circle
                              cx={11}
                              cy={11}
                              fill={isColumnActive ? "var(--ink-strong, #111113)" : "var(--ink, #1c1c1e)"}
                              fillOpacity={opacity}
                              r={radius}
                            />
                          </svg>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
