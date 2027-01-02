import React, { useState } from 'react';
import { Star, Users, CheckCircle2, X } from 'lucide-react';
import './IndividualRatingsPicker.css';

export interface RateableMember {
  userId: string;
  name: string;
  universityId?: string;
  department?: string;
  role?: string;
  isSubmitter: boolean;
}

export interface IndividualRatingDraft {
  rating: number; // 0 = skipped / not rated, 1..5 = stars
  feedback: string;
}

export type IndividualRatingsDraftMap = Record<string, IndividualRatingDraft>;

const extractId = (val: any): string => {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  return String(val._id || val.id || '').trim();
};

export const getRateableMembers = (task: any): RateableMember[] => {
  if (!task) return [];
  const submitterId = extractId(task.reviewRequestedBy);
  const map = new Map<string, RateableMember>();

  const pushUser = (raw: any) => {
    const id = extractId(raw);
    if (!id) return;
    if (map.has(id)) {
      if (id === submitterId) {
        map.get(id)!.isSubmitter = true;
      }
      return;
    }
    const obj = typeof raw === 'object' && raw !== null ? raw : null;
    map.set(id, {
      userId: id,
      name: obj?.name || 'Assignee',
      universityId: obj?.universityId || undefined,
      department: obj?.department || undefined,
      role: obj?.role || undefined,
      isSubmitter: Boolean(submitterId && id === submitterId),
    });
  };

  if (Array.isArray(task.coAssignees)) {
    task.coAssignees.forEach(pushUser);
  }
  pushUser(task.delegatedTo);
  pushUser(task.assignedTo);
  pushUser(task.reviewRequestedBy);

  return Array.from(map.values()).sort((a, b) => {
    if (a.isSubmitter !== b.isSubmitter) return a.isSubmitter ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
};

export const initIndividualRatingsMap = (
  members: RateableMember[],
  defaultRating: number = 5
): IndividualRatingsDraftMap => {
  const draft: IndividualRatingsDraftMap = {};
  members.forEach((m) => {
    draft[m.userId] = { rating: defaultRating, feedback: '' };
  });
  return draft;
};

export const toIndividualRatingsPayload = (
  members: RateableMember[],
  drafts: IndividualRatingsDraftMap
) =>
  members.map((m) => {
    const entry = drafts[m.userId];
    return {
      userId: m.userId,
      rating: entry ? entry.rating : 0,
      feedback: entry?.feedback?.trim() || undefined,
    };
  });

const getInitials = (name: string) =>
  name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('') || 'U';

interface IndividualRatingsPickerProps {
  members: RateableMember[];
  values: IndividualRatingsDraftMap;
  onChange: (next: IndividualRatingsDraftMap) => void;
  disabled?: boolean;
}

export const IndividualRatingsPicker: React.FC<IndividualRatingsPickerProps> = ({
  members,
  values,
  onChange,
  disabled = false,
}) => {
  const [hovered, setHovered] = useState<Record<string, number>>({});

  const ratedCount = members.filter((m) => (values[m.userId]?.rating || 0) > 0).length;

  const setMemberRating = (userId: string, stars: number) => {
    if (disabled) return;
    const prev = values[userId] || { rating: 0, feedback: '' };
    const nextRating = prev.rating === stars ? 0 : stars;
    onChange({
      ...values,
      [userId]: { ...prev, rating: nextRating },
    });
  };

  const setMemberFeedback = (userId: string, feedback: string) => {
    if (disabled) return;
    const prev = values[userId] || { rating: 0, feedback: '' };
    onChange({
      ...values,
      [userId]: { ...prev, feedback },
    });
  };

  const applyAll = (stars: number) => {
    if (disabled) return;
    const next: IndividualRatingsDraftMap = {};
    members.forEach((m) => {
      next[m.userId] = {
        rating: stars,
        feedback: values[m.userId]?.feedback || '',
      };
    });
    onChange(next);
  };

  return (
    <div className="irp-container">
      <div className="irp-header">
        <div className="irp-header-left">
          <Users size={15} />
          <span>Individual Ratings ({ratedCount} of {members.length} rated)</span>
        </div>
        <div className="irp-quick-actions">
          <span className="irp-quick-label">Quick fill:</span>
          <button
            type="button"
            className="irp-quick-btn"
            onClick={() => applyAll(5)}
            disabled={disabled}
          >
            All 5★
          </button>
          <button
            type="button"
            className="irp-quick-btn"
            onClick={() => applyAll(4)}
            disabled={disabled}
          >
            All 4★
          </button>
          <button
            type="button"
            className="irp-quick-btn skip"
            onClick={() => applyAll(0)}
            disabled={disabled}
          >
            Skip All
          </button>
        </div>
      </div>

      <p className="irp-hint">
        Rate each member individually (1–5 stars). Click the active star or <strong>Skip</strong> to leave a non-contributor unrated — each member only receives their own score.
      </p>

      <div className="irp-list">
        {members.map((member) => {
          const entry = values[member.userId] || { rating: 0, feedback: '' };
          const activeStars = hovered[member.userId] || entry.rating || 0;
          const isSkipped = entry.rating <= 0;

          return (
            <div key={member.userId} className={`irp-row ${isSkipped ? 'skipped' : ''}`}>
              <div className="irp-row-top">
                <div className="irp-member-info">
                  <div className="irp-avatar">{getInitials(member.name)}</div>
                  <div className="irp-member-meta">
                    <div className="irp-member-name-line">
                      <span className="irp-member-name">{member.name}</span>
                      {member.isSubmitter && (
                        <span className="irp-submitter-badge">
                          <CheckCircle2 size={10} /> Submitted
                        </span>
                      )}
                    </div>
                    <span className="irp-member-sub">
                      {member.universityId ? `ID: ${member.universityId}` : 'Assignee'}
                      {member.department ? ` • ${member.department}` : ''}
                    </span>
                  </div>
                </div>

                <div className="irp-rating-controls">
                  <div
                    className="irp-stars"
                    onMouseLeave={() => setHovered((prev) => ({ ...prev, [member.userId]: 0 }))}
                  >
                    {[1, 2, 3, 4, 5].map((star) => {
                      const filled = star <= activeStars;
                      return (
                        <button
                          key={star}
                          type="button"
                          className="irp-star-btn"
                          onClick={() => setMemberRating(member.userId, star)}
                          onMouseEnter={() => setHovered((prev) => ({ ...prev, [member.userId]: star }))}
                          aria-label={`Rate ${member.name} ${star} star${star === 1 ? '' : 's'}`}
                          disabled={disabled}
                        >
                          <Star
                            size={20}
                            fill={filled ? '#eab308' : 'none'}
                            color={filled ? '#eab308' : '#cbd5e1'}
                          />
                        </button>
                      );
                    })}
                  </div>
                  <span className={`irp-score-pill ${isSkipped ? 'muted' : ''}`}>
                    {isSkipped ? 'Skipped' : `${entry.rating}/5`}
                  </span>
                  {!isSkipped && (
                    <button
                      type="button"
                      className="irp-skip-btn"
                      onClick={() => setMemberRating(member.userId, entry.rating)}
                      disabled={disabled}
                      title="Leave this member unrated"
                    >
                      <X size={12} /> Skip
                    </button>
                  )}
                </div>
              </div>

              {!isSkipped && (
                <input
                  type="text"
                  className="irp-feedback-input"
                  placeholder={`Optional feedback for ${member.name}...`}
                  value={entry.feedback}
                  onChange={(e) => setMemberFeedback(member.userId, e.target.value)}
                  maxLength={500}
                  disabled={disabled}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

interface IndividualRatingsDisplayProps {
  ratings: any[];
  ratedByFallback?: any;
  compact?: boolean;
}

export const IndividualRatingsDisplay: React.FC<IndividualRatingsDisplayProps> = ({
  ratings,
  ratedByFallback,
  compact = false,
}) => {
  if (!Array.isArray(ratings) || ratings.length === 0) return null;

  return (
    <div className={`ird-box ${compact ? 'compact' : ''}`}>
      <div className="ird-header">
        <span className="ird-title">
          <Users size={13} /> Individual Performance Ratings ({ratings.length})
        </span>
        {(ratings[0]?.ratedBy?.name || ratedByFallback?.name) && (
          <span className="ird-rater">
            Rated by {ratings[0]?.ratedBy?.name || ratedByFallback?.name}
          </span>
        )}
      </div>

      <div className="ird-list">
        {ratings.map((entry: any, idx: number) => {
          const member = entry?.user && typeof entry.user === 'object' ? entry.user : null;
          const memberName = member?.name || 'Assignee';
          const memberId = member?.universityId;
          const score = Number(entry?.rating) || 0;

          return (
            <div key={member?._id || member?.id || idx} className="ird-row">
              <div className="ird-row-main">
                <div className="ird-member">
                  <strong className="ird-name">{memberName}</strong>
                  {memberId && <span className="ird-id">(ID: {memberId})</span>}
                </div>
                <div className="ird-stars-wrap">
                  <span className="ird-stars">
                    {[1, 2, 3, 4, 5].map((s) => (
                      <Star
                        key={s}
                        size={14}
                        fill={s <= score ? '#eab308' : 'none'}
                        color={s <= score ? '#eab308' : '#cbd5e1'}
                      />
                    ))}
                  </span>
                  <span className="ird-score">{score}/5</span>
                </div>
              </div>
              {entry?.feedback && (
                <p className="ird-feedback">"{entry.feedback}"</p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
