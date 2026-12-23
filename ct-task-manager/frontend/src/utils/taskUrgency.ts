import React from 'react';

export type Urgency = 'RED' | 'YELLOW' | 'GREEN' | 'OVERDUE' | 'ON_HOLD';

export interface TaskUrgencyInput {
  deadline: string;
  status?: string;
  submittedAt?: string | Date | null;
  completedAt?: string | Date | null;
  updatedAt?: string | Date | null;
  priority?: 'low' | 'medium' | 'high' | string | null;
}

/**
 * Calculates priority from deadline automatically:
 *  - 0-5 days remaining: 'high'
 *  - 6-10 days remaining: 'medium'
 *  - 11+ days remaining: 'low'
 */
export const getAutoPriorityFromDeadline = (deadlineString: string): 'low' | 'medium' | 'high' => {
  if (!deadlineString) return 'medium';
  const deadline = new Date(deadlineString);
  if (isNaN(deadline.getTime())) return 'medium';
  const now = new Date();
  deadline.setHours(0, 0, 0, 0);
  now.setHours(0, 0, 0, 0);
  const diffTime = deadline.getTime() - now.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  if (diffDays <= 5) return 'high';
  if (diffDays <= 10) return 'medium';
  return 'low';
};

/**
 * Calculates task urgency dynamically based on the deadline.
 * If task is submitted or completed, the calculation is frozen at the submission/completion date.
 * If creator set a custom manual priority (high/medium/low), that priority takes precedence.
 * Rules:
 *  - passed: OVERDUE
 *  - custom priority: RED (high), YELLOW (medium), GREEN (low)
 *  - auto deadline fallback: 0-5 days (RED), 6-10 days (YELLOW), 11+ days (GREEN)
 */
export const calculateUrgency = (
  taskOrDeadline: TaskUrgencyInput | string,
  status?: string,
  submittedOrCompletedAt?: string | Date | null
): Urgency => {
  let deadlineString = '';
  let taskStatus = status;
  let freezeDate = submittedOrCompletedAt;
  let customPriority: string | null | undefined = null;

  if (typeof taskOrDeadline === 'object' && taskOrDeadline !== null) {
    deadlineString = taskOrDeadline.deadline;
    taskStatus = taskOrDeadline.status;
    freezeDate = taskOrDeadline.submittedAt || taskOrDeadline.completedAt || taskOrDeadline.updatedAt;
    customPriority = taskOrDeadline.priority;
  } else {
    deadlineString = taskOrDeadline;
  }

  if (taskStatus === 'on_hold') {
    return 'ON_HOLD';
  }

  if (!deadlineString) {
    if (customPriority) {
      const cp = String(customPriority).toLowerCase().trim();
      if (cp === 'high' || cp === 'red') return 'RED';
      if (cp === 'medium' || cp === 'yellow') return 'YELLOW';
      if (cp === 'low' || cp === 'green') return 'GREEN';
    }
    return 'GREEN';
  }

  const deadline = new Date(deadlineString);
  let comparisonDate = new Date();

  // If task has been submitted or completed, freeze comparison date at the submission/completion time
  if (
    taskStatus === 'submitted_for_review' ||
    taskStatus === 'completed' ||
    taskStatus === 'approved'
  ) {
    if (freezeDate) {
      comparisonDate = new Date(freezeDate);
    }
  }

  // Reset time to start of day for pure date difference
  deadline.setHours(0, 0, 0, 0);
  const compDay = new Date(comparisonDate);
  compDay.setHours(0, 0, 0, 0);

  const diffTime = deadline.getTime() - compDay.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

  if (diffDays < 0) {
    return 'OVERDUE';
  }

  // If a manual priority is set on the task, honor it:
  if (customPriority) {
    const cp = String(customPriority).toLowerCase().trim();
    if (cp === 'high' || cp === 'red') return 'RED';
    if (cp === 'medium' || cp === 'yellow') return 'YELLOW';
    if (cp === 'low' || cp === 'green') return 'GREEN';
  }

  if (diffDays <= 5) {
    return 'RED';
  } else if (diffDays <= 10) {
    return 'YELLOW';
  } else {
    return 'GREEN';
  }
};

export const getUrgencyColor = (urgency: Urgency): string => {
  switch (urgency) {
    case 'RED': return '#ef4444'; // Tailwind red-500
    case 'YELLOW': return '#eab308'; // Tailwind yellow-500
    case 'GREEN': return '#22c55e'; // Tailwind green-500
    case 'OVERDUE': return '#757b81ff';
    case 'ON_HOLD': return '#14b8a6'; // Lighter Teal
    default: return '#6b7280'; // gray
  }
};

export const getUrgencyBadgeClass = (urgency: Urgency): string => {
  switch (urgency) {
    case 'RED': return 'badge-danger';
    case 'YELLOW': return 'badge-warning';
    case 'GREEN': return 'badge-success';
    case 'OVERDUE': return 'badge-dark'; // Assume a dark/strong styling
    case 'ON_HOLD': return 'badge-teal';
    default: return 'badge-secondary';
  }
};

/**
 * Returns inline style object for task cards based on urgency.
 * Used globally across all pages that display task cards.
 */
export const getUrgencyCardStyle = (urgency: Urgency): React.CSSProperties => {
  switch (urgency) {
    case 'RED':
      return {
        backgroundColor: '#fef2f2',
        borderLeft: '4px solid #ef4444',
        borderColor: '#fecaca',
      };
    case 'YELLOW':
      return {
        backgroundColor: '#fefce8',
        borderLeft: '4px solid #eab308',
        borderColor: '#fef08a',
      };
    case 'GREEN':
      return {
        backgroundColor: '#f0fdf4',
        borderLeft: '4px solid #22c55e',
        borderColor: '#bbf7d0',
      };
    case 'OVERDUE':
      return {
        backgroundColor: '#f1f5f9',
        borderColor: '#cbd5e1',
        borderLeft: '4px solid #64748B',
      };
    case 'ON_HOLD':
      return {
        backgroundColor: '#f2fcfb',
        borderColor: '#99f6e4',
        borderLeft: '4px solid #2dd4bf',
      };
    default:
      return {
        backgroundColor: '#f8fafc',
        borderLeft: '4px solid #94a3b8',
        borderColor: '#e2e8f0',
      };
  }
};

/**
 * Returns the priority label text for display.
 */
export const getUrgencyLabel = (urgency: Urgency): string => {
  switch (urgency) {
    case 'RED': return 'High Priority';
    case 'YELLOW': return 'Medium Priority';
    case 'GREEN': return 'Low Priority';
    case 'OVERDUE': return 'Overdue';
    case 'ON_HOLD': return 'On Hold';
    default: return '';
  }
};

export type DeadlineSortOption =
  | 'default'
  | 'deadline_nearest'
  | 'deadline_farthest'
  | 'overdue_most'
  | 'overdue_least';

export const DEADLINE_SORT_OPTIONS: ReadonlyArray<{ value: DeadlineSortOption; label: string }> = [
  { value: 'default', label: 'Sort by Deadline (Default)' },
  { value: 'deadline_nearest', label: 'Deadline: Nearest First' },
  { value: 'deadline_farthest', label: 'Deadline: Farthest First' },
  { value: 'overdue_most', label: 'Most Overdue First' },
  { value: 'overdue_least', label: 'Least Overdue First' },
];

/**
 * Returns calendar-day difference between task deadline and reference date (defaults to today).
 * Positive = days left, 0 = due today, negative = days overdue, null = no valid deadline.
 * Uses local start-of-day timestamps + Math.round to avoid time-of-day & DST off-by-one bugs.
 */
export const getDeadlineDayDiff = (
  deadlineInput?: string | Date | null,
  referenceDate: Date = new Date()
): number | null => {
  if (!deadlineInput) return null;
  const deadline = new Date(deadlineInput);
  if (isNaN(deadline.getTime())) return null;

  const deadlineDay = new Date(deadline);
  deadlineDay.setHours(0, 0, 0, 0);
  const refDay = new Date(referenceDate);
  refDay.setHours(0, 0, 0, 0);

  return Math.round((deadlineDay.getTime() - refDay.getTime()) / (1000 * 60 * 60 * 24));
};

/**
 * Formats deadline into human-readable days remaining / overdue text:
 * - Future: "5 Days Left" / "1 Day Left"
 * - Today: "Due Today"
 * - Past: "3 Days Overdue" / "1 Day Overdue"
 * - Missing: "No Deadline"
 */
export const formatDeadlineRemaining = (
  deadlineInput?: string | Date | null,
  referenceDate: Date = new Date()
): { text: string; diffDays: number | null; category: 'upcoming' | 'today' | 'overdue' | 'none' } => {
  const diffDays = getDeadlineDayDiff(deadlineInput, referenceDate);
  if (diffDays === null) {
    return { text: 'No Deadline', diffDays: null, category: 'none' };
  }
  if (diffDays === 0) {
    return { text: 'Due Today', diffDays: 0, category: 'today' };
  }
  if (diffDays > 0) {
    return {
      text: `${diffDays} ${diffDays === 1 ? 'Day' : 'Days'} Left`,
      diffDays,
      category: 'upcoming',
    };
  }
  const overdueDays = Math.abs(diffDays);
  return {
    text: `${overdueDays} ${overdueDays === 1 ? 'Day' : 'Days'} Overdue`,
    diffDays,
    category: 'overdue',
  };
};

/**
 * Sorts tasks by deadline days remaining or overdue across all statuses.
 * Tasks without valid deadlines always appear at the bottom.
 */
export const sortTasksByDeadline = <
  T extends { deadline?: string | Date | null; createdAt?: string | Date | null; _id?: string; id?: string }
>(
  tasks: T[],
  sortOption: DeadlineSortOption,
  referenceDate: Date = new Date()
): T[] => {
  if (sortOption === 'default') return [...tasks];

  const getRank = (diff: number | null) => {
    if (diff === null) return { group: 2, primary: 0 };
    if (sortOption === 'deadline_nearest') {
      return diff >= 0 ? { group: 0, primary: diff } : { group: 1, primary: Math.abs(diff) };
    }
    if (sortOption === 'deadline_farthest') {
      return diff >= 0 ? { group: 0, primary: -diff } : { group: 1, primary: Math.abs(diff) };
    }
    if (sortOption === 'overdue_most') {
      return diff < 0 ? { group: 0, primary: diff } : { group: 1, primary: diff };
    }
    // overdue_least
    return diff < 0 ? { group: 0, primary: -diff } : { group: 1, primary: diff };
  };

  return [...tasks].sort((a, b) => {
    const diffA = getDeadlineDayDiff(a.deadline, referenceDate);
    const diffB = getDeadlineDayDiff(b.deadline, referenceDate);
    const rankA = getRank(diffA);
    const rankB = getRank(diffB);

    if (rankA.group !== rankB.group) return rankA.group - rankB.group;
    if (rankA.primary !== rankB.primary) return rankA.primary - rankB.primary;

    if (diffA !== null && diffB !== null) {
      const tsA = new Date(a.deadline as string | Date).getTime();
      const tsB = new Date(b.deadline as string | Date).getTime();
      if (tsA !== tsB) {
        return sortOption === 'deadline_farthest' ? tsB - tsA : tsA - tsB;
      }
    }

    const ca = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const cb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (ca !== cb) return cb - ca;
    return String(b._id || b.id || '').localeCompare(String(a._id || a.id || ''));
  });
};
