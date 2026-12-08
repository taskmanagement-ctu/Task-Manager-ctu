import React, { useEffect, useId, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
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
 * Input-based bottom page navigation: enter a page number and go directly.
 * Values above totalPages clamp to the last page.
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
  const inputId = useId();
  const [inputValue, setInputValue] = useState<string>(String(currentPage));

  useEffect(() => {
    setInputValue(String(currentPage));
  }, [currentPage]);

  if (totalPages <= 1) return null;

  const commitPage = () => {
    const trimmed = inputValue.trim();
    if (!trimmed) {
      setInputValue(String(currentPage));
      return;
    }

    const parsed = parseInt(trimmed, 10);
    if (Number.isNaN(parsed)) {
      setInputValue(String(currentPage));
      return;
    }

    // Clamp to [1, totalPages] so numbers greater than the last page open the last page
    const targetPage = Math.min(totalPages, Math.max(1, parsed));
    setInputValue(String(targetPage));

    if (targetPage !== currentPage) {
      onPageChange(targetPage);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!disabled) {
      commitPage();
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className={`page-selector-bar ${compact ? 'compact' : ''} ${className}`.trim()}
      style={style}
    >
      <button
        type="button"
        className="page-selector-arrow-btn"
        aria-label="Previous page"
        title="Previous page"
        disabled={disabled || currentPage <= 1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onPageChange(Math.max(1, currentPage - 1))}
      >
        <ChevronLeft size={16} />
      </button>
      <label className="page-selector-label" htmlFor={inputId}>
        Go to page
      </label>
      <input
        id={inputId}
        type="text"
        inputMode="numeric"
        aria-label="Page number"
        className="page-selector-input"
        value={inputValue}
        disabled={disabled}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          const digitsOnly = e.target.value.replace(/\D/g, '');
          setInputValue(digitsOnly);
        }}
        onBlur={() => {
          if (!disabled) {
            commitPage();
          }
        }}
      />
      <span className="page-selector-meta">
        of {totalPages}
        {typeof totalItems === 'number' ? ` (${totalItems} total)` : ''}
      </span>
      <button
        type="submit"
        className="page-selector-go-btn"
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
      >
        Go
      </button>
      <button
        type="button"
        className="page-selector-arrow-btn"
        aria-label="Next page"
        title="Next page"
        disabled={disabled || currentPage >= totalPages}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
      >
        <ChevronRight size={16} />
      </button>
    </form>
  );
};

export default PageSelector;
