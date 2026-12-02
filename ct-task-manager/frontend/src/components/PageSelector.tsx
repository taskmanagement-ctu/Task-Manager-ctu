import React, { useId } from 'react';
import './PageSelector.css';

interface PageSelectorProps {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  disabled?: boolean;
  totalItems?: number;
  compact?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Dropdown-based bottom page navigation ("select and go").
 */
const PageSelector: React.FC<PageSelectorProps> = ({
  currentPage,
  totalPages,
  onPageChange,
  disabled = false,
  totalItems,
  compact = false,
  className = '',
  style,
}) => {
  const selectId = useId();

  if (totalPages <= 1) return null;

  const pages = Array.from({ length: totalPages }, (_, i) => i + 1);

  return (
    <div
      className={`page-selector-bar ${compact ? 'compact' : ''} ${className}`.trim()}
      style={style}
    >
      <label className="page-selector-label" htmlFor={selectId}>
        Go to page
      </label>
      <select
        id={selectId}
        aria-label="Select page"
        className="page-selector-select"
        value={currentPage}
        disabled={disabled}
        onChange={(e) => {
          const selected = Number(e.target.value);
          if (!Number.isNaN(selected) && selected >= 1 && selected <= totalPages) {
            onPageChange(selected);
          }
        }}
      >
        {pages.map((p) => (
          <option key={p} value={p}>
            Page {p}
          </option>
        ))}
      </select>
      <span className="page-selector-meta">
        of {totalPages}
        {typeof totalItems === 'number' ? ` (${totalItems} total)` : ''}
      </span>
    </div>
  );
};

export default PageSelector;
