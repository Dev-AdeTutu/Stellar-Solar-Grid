"use client";

import React from "react";
import styles from './Skeleton.module.css';

export function Skeleton({ width = "100%", height = 20 }: { width?: string; height?: number }) {
  return (
    <div
      className={styles.skeleton}
      style={{ width, height }}
      aria-hidden="true"
    />
  );
}

/**
 * Layout-matched skeleton variants (#1392). Each variant mirrors the
 * dimensions of the real component it stands in for so that swapping the
 * skeleton for loaded content produces no cumulative layout shift.
 */

export function MeterCardSkeleton() {
  return (
    <div
      className="rounded-xl border border-white/10 bg-solar-dark/50 p-4 space-y-3"
      aria-hidden="true"
      data-skeleton="meter-card"
    >
      <div className="flex items-center justify-between gap-2">
        <Skeleton width="40%" height={18} />
        <Skeleton width="64px" height={22} />
      </div>
      <Skeleton width="60%" height={14} />
      <Skeleton width="45%" height={14} />
      <div className="flex gap-2 pt-1">
        <Skeleton width="72px" height={28} />
        <Skeleton width="72px" height={28} />
      </div>
    </div>
  );
}

export function ChartPanelSkeleton() {
  return (
    <div
      className="rounded-xl border border-white/10 bg-solar-dark/50 p-4 space-y-3"
      aria-hidden="true"
      data-skeleton="chart-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <Skeleton width="140px" height={14} />
        <Skeleton width="96px" height={20} />
      </div>
      <Skeleton width="100%" height={180} />
      <div className="flex justify-between gap-2">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <Skeleton key={i} width="32px" height={10} />
        ))}
      </div>
    </div>
  );
}

export function TableRowSkeleton({ columns = 4 }: { columns?: number }) {
  return (
    <tr aria-hidden="true" data-skeleton="table-row">
      {Array.from({ length: columns }).map((_, i) => (
        <td key={i} className="py-3 px-4">
          <Skeleton width={i === 0 ? "60%" : "80%"} height={14} />
        </td>
      ))}
    </tr>
  );
}

export function StatBadgeSkeleton() {
  return (
    <span
      className="inline-flex items-center"
      aria-hidden="true"
      data-skeleton="stat-badge"
    >
      <Skeleton width="88px" height={24} />
    </span>
  );
}
