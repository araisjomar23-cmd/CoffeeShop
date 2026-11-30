"use client";

import { useState } from "react";
import { formatPeso } from "@/lib/money";
import styles from "./dashboard.module.css";

export type SalesTrendPoint = {
  key: string;
  label: string;
  total: number;
  orderCount: number;
  tooltip: string;
  isToday: boolean;
  isBest: boolean;
};

export default function SalesTrendChart({ points, fitDesktop, fitPhone }: { points: SalesTrendPoint[]; fitDesktop: boolean; fitPhone: boolean }) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const maxTotal = Math.max(0, ...points.map((point) => point.total));
  const activePoint = points.find((point) => point.key === hoveredKey) ?? points.find((point) => point.key === selectedKey);

  return <>
    <div className={styles.trendScroller}>
      <div
        role="group"
        aria-label="Sales bars by date"
        className={`${styles.trendChart} ${fitDesktop ? styles.trendChartFit : styles.trendChartScroll} ${fitPhone ? styles.trendChartPhoneFit : ""}`}
        style={fitDesktop ? { gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` } : undefined}
      >
        {points.map((point) => {
          const height = point.total === 0 ? 0 : Math.max(5, Math.round(point.total / maxTotal * 112));
          const accessibleText = `${point.tooltip}${point.isBest ? " Best day." : ""}${point.isToday ? " Today." : ""}`;
          return <button
            key={point.key}
            type="button"
            aria-label={accessibleText}
            aria-pressed={selectedKey === point.key}
            title={accessibleText}
            onClick={() => setSelectedKey((current) => current === point.key ? null : point.key)}
            onMouseEnter={() => setHoveredKey(point.key)}
            onMouseLeave={() => setHoveredKey(null)}
            onFocus={() => setHoveredKey(point.key)}
            onBlur={() => setHoveredKey(null)}
            className={`${styles.trendColumn} ${point.isToday ? styles.trendToday : ""} ${point.isBest ? styles.trendBest : ""}`}
          >
            <span className={styles.trendTopValue}>{point.isBest ? formatPeso(point.total) : ""}</span>
            <span className={styles.trendTrack} aria-hidden="true"><span className={`${styles.trendBar} ${point.isToday ? styles.trendTodayBar : ""}`} style={{ height: `${height}px` }} /></span>
            <span className={styles.trendLabel}>{point.label}{point.isBest && <i className={styles.trendBestDot} aria-hidden="true" />}</span>
          </button>;
        })}
      </div>
    </div>
    {activePoint && <p role="status" aria-live="polite" className={styles.trendSelection}>{activePoint.tooltip}{activePoint.isBest ? " · Best day" : ""}{activePoint.isToday ? " · Today" : ""}</p>}
  </>;
}
