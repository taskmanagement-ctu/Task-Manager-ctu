import React from 'react';
import './Skeleton.css';

interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  radius?: string | number;
  circle?: boolean;
  pill?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export const SkeletonBlock: React.FC<SkeletonProps> = ({
  width = '100%',
  height = 14,
  radius,
  circle = false,
  pill = false,
  className = '',
  style,
}) => (
  <span
    aria-hidden="true"
    className={`sk-block ${circle ? 'sk-circle' : ''} ${pill ? 'sk-pill' : ''} ${className}`}
    style={{
      width: typeof width === 'number' ? `${width}px` : width,
      height: typeof height === 'number' ? `${height}px` : height,
      ...(radius !== undefined
        ? { borderRadius: typeof radius === 'number' ? `${radius}px` : radius }
        : {}),
      ...style,
    }}
  />
);

export const TaskCardSkeletonGrid: React.FC<{ count?: number; className?: string }> = ({
  count = 6,
  className = '',
}) => (
  <div className={`sk-task-grid ${className}`} role="status" aria-label="Loading tasks">
    {Array.from({ length: count }).map((_, idx) => (
      <div className="sk-card" key={idx}>
        <div className="sk-row-between">
          <div className="sk-row">
            <SkeletonBlock width={58} height={16} />
            <SkeletonBlock width={66} height={18} pill />
          </div>
          <SkeletonBlock width={82} height={20} pill />
        </div>
        <SkeletonBlock width="84%" height={18} />
        <div className="sk-col" style={{ gap: '0.35rem' }}>
          <SkeletonBlock width="100%" height={12} />
          <SkeletonBlock width="68%" height={12} />
        </div>
        <div className="sk-divider" />
        <div className="sk-row-between">
          <div className="sk-row">
            <SkeletonBlock width={30} height={30} circle />
            <div className="sk-col" style={{ gap: '0.3rem' }}>
              <SkeletonBlock width={110} height={12} />
              <SkeletonBlock width={68} height={10} />
            </div>
          </div>
          <SkeletonBlock width={90} height={22} pill />
        </div>
      </div>
    ))}
  </div>
);

export const ReviewCardSkeletonList: React.FC<{ count?: number }> = ({ count = 3 }) => (
  <div className="sk-review-list" role="status" aria-label="Loading review tasks">
    {Array.from({ length: count }).map((_, idx) => (
      <div className="sk-review-card" key={idx}>
        <div className="sk-row-between">
          <div className="sk-row">
            <SkeletonBlock width={64} height={22} pill />
            <SkeletonBlock width={130} height={22} pill />
            <SkeletonBlock width={90} height={22} pill />
          </div>
          <SkeletonBlock width={138} height={24} pill />
        </div>
        <SkeletonBlock width="62%" height={20} />
        <SkeletonBlock width="90%" height={13} />
        <div className="sk-people-grid">
          <div className="sk-person-box">
            <SkeletonBlock width={34} height={34} circle />
            <div className="sk-col">
              <SkeletonBlock width="65%" height={13} />
              <SkeletonBlock width="45%" height={11} />
            </div>
          </div>
          <div className="sk-person-box">
            <SkeletonBlock width={34} height={34} circle />
            <div className="sk-col">
              <SkeletonBlock width="58%" height={13} />
              <SkeletonBlock width="40%" height={11} />
            </div>
          </div>
        </div>
        <div className="sk-divider" />
        <div className="sk-row-between">
          <SkeletonBlock width={112} height={32} radius={8} />
          <div className="sk-row">
            <SkeletonBlock width={120} height={32} radius={8} />
            <SkeletonBlock width={126} height={32} radius={8} />
          </div>
        </div>
      </div>
    ))}
  </div>
);

export const ListRowSkeletons: React.FC<{ count?: number; avatar?: boolean; compact?: boolean }> = ({
  count = 5,
  avatar = true,
  compact = false,
}) => (
  <div className="sk-list" role="status" aria-label="Loading list">
    {Array.from({ length: count }).map((_, idx) => (
      <div
        className="sk-list-item"
        key={idx}
        style={compact ? { padding: '0.55rem 0.65rem', border: 'none' } : undefined}
      >
        {avatar && <SkeletonBlock width={compact ? 30 : 38} height={compact ? 30 : 38} circle />}
        <div className="sk-col" style={{ gap: '0.35rem' }}>
          <SkeletonBlock width={idx % 2 === 0 ? '68%' : '54%'} height={compact ? 12 : 14} />
          <SkeletonBlock width={idx % 2 === 0 ? '42%' : '48%'} height={compact ? 10 : 11} />
        </div>
      </div>
    ))}
  </div>
);

export const CardGridSkeleton: React.FC<{ count?: number }> = ({ count = 6 }) => (
  <div className="sk-card-grid" role="status" aria-label="Loading cards">
    {Array.from({ length: count }).map((_, idx) => (
      <div className="sk-simple-card" key={idx}>
        <div className="sk-row-between">
          <SkeletonBlock width={38} height={38} radius={10} />
          <SkeletonBlock width={64} height={20} pill />
        </div>
        <SkeletonBlock width="72%" height={17} />
        <SkeletonBlock width="48%" height={12} />
        <div className="sk-divider" />
        <div className="sk-row-between">
          <SkeletonBlock width={84} height={26} radius={6} />
          <SkeletonBlock width={58} height={26} radius={6} />
        </div>
      </div>
    ))}
  </div>
);

export const TableSkeletonRows: React.FC<{ rows?: number; cols?: number }> = ({
  rows = 6,
  cols = 5,
}) => (
  <div className="sk-table-wrap" role="status" aria-label="Loading table">
    {Array.from({ length: rows }).map((_, rIdx) => (
      <div className="sk-table-row" key={rIdx}>
        <SkeletonBlock width={32} height={32} circle />
        {Array.from({ length: Math.max(1, cols - 1) }).map((__, cIdx) => (
          <SkeletonBlock
            key={cIdx}
            width={cIdx === 0 ? '24%' : `${Math.max(10, Math.round(64 / Math.max(1, cols - 1)))}%`}
            height={cIdx === cols - 2 ? 22 : 13}
            pill={cIdx === cols - 2}
          />
        ))}
      </div>
    ))}
  </div>
);

export const ProfileSkeleton: React.FC = () => (
  <div className="sk-page-shell" role="status" aria-label="Loading profile">
    <div className="sk-simple-card" style={{ padding: '1.75rem' }}>
      <div className="sk-row" style={{ gap: '1.2rem', flexWrap: 'wrap' }}>
        <SkeletonBlock width={76} height={76} circle />
        <div className="sk-col" style={{ gap: '0.55rem' }}>
          <SkeletonBlock width={220} height={22} />
          <SkeletonBlock width={160} height={14} />
          <div className="sk-row">
            <SkeletonBlock width={90} height={22} pill />
            <SkeletonBlock width={120} height={22} pill />
          </div>
        </div>
      </div>
    </div>
    <div className="sk-kpi-grid">
      {Array.from({ length: 4 }).map((_, idx) => (
        <div className="sk-kpi-card" key={idx}>
          <SkeletonBlock width="55%" height={12} />
          <SkeletonBlock width="42%" height={26} />
          <SkeletonBlock width="70%" height={10} />
        </div>
      ))}
    </div>
    <ListRowSkeletons count={4} />
  </div>
);

export const NaacDashboardSkeleton: React.FC = () => (
  <div className="sk-page-shell" role="status" aria-label="Loading NAAC report">
    <div className="sk-row-between" style={{ flexWrap: 'wrap' }}>
      <div className="sk-col">
        <SkeletonBlock width={260} height={26} />
        <SkeletonBlock width={380} height={13} />
      </div>
      <SkeletonBlock width={130} height={36} radius={8} />
    </div>
    <div className="sk-kpi-grid">
      {Array.from({ length: 4 }).map((_, idx) => (
        <div className="sk-kpi-card" key={idx}>
          <SkeletonBlock width="60%" height={12} />
          <SkeletonBlock width="45%" height={28} />
          <SkeletonBlock width="75%" height={10} />
        </div>
      ))}
    </div>
    <TableSkeletonRows rows={6} cols={6} />
  </div>
);

export const ChatDrawerSkeleton: React.FC = () => (
  <div className="sk-chat-wrap" role="status" aria-label="Loading messages">
    <div className="sk-chat-bubble">
      <SkeletonBlock width={80} height={10} />
      <SkeletonBlock width={210} height={46} radius={12} />
    </div>
    <div className="sk-chat-bubble right">
      <SkeletonBlock width={60} height={10} />
      <SkeletonBlock width={185} height={42} radius={12} />
    </div>
    <div className="sk-chat-bubble">
      <SkeletonBlock width={90} height={10} />
      <SkeletonBlock width={240} height={58} radius={12} />
    </div>
    <div className="sk-chat-bubble right">
      <SkeletonBlock width={55} height={10} />
      <SkeletonBlock width={150} height={38} radius={12} />
    </div>
  </div>
);

export const PageBootSkeleton: React.FC = () => (
  <div className="sk-boot-screen" role="status" aria-label="Loading application">
    <div className="sk-boot-card">
      <div className="sk-row" style={{ gap: '0.85rem' }}>
        <SkeletonBlock width={44} height={44} radius={12} />
        <div className="sk-col">
          <SkeletonBlock width="62%" height={18} />
          <SkeletonBlock width="40%" height={12} />
        </div>
      </div>
      <SkeletonBlock width="100%" height={12} />
      <SkeletonBlock width="86%" height={12} />
      <div className="sk-divider" />
      <div className="sk-row">
        <SkeletonBlock width="48%" height={36} radius={8} />
        <SkeletonBlock width="48%" height={36} radius={8} />
      </div>
    </div>
  </div>
);
