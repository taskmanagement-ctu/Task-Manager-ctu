export interface ExtractedTaskRating {
  rating: number;
  feedback: string | null;
  ratedBy: any;
  ratedAt: Date | string | null;
}

/**
 * Resolves a single user's rating on a task.
 * - If `individualRatings` has entries, ONLY the entry belonging to `userId` is returned
 *   (so skipped/unrated collaborators are not falsely credited another member's score).
 * - Otherwise falls back to legacy single-rating attribution (`ratedUser || delegatedTo || assignedTo`).
 */
export const getUserRatingFromTask = (
  task: any,
  userId: string
): ExtractedTaskRating | null => {
  if (!task || !userId) return null;

  const individual = Array.isArray(task.individualRatings) ? task.individualRatings : [];
  if (individual.length > 0) {
    const match = individual.find((entry: any) => {
      const entryUserId = (entry?.user?._id || entry?.user)?.toString();
      return entryUserId === userId;
    });
    if (!match || typeof match.rating !== 'number' || match.rating <= 0) {
      return null;
    }
    return {
      rating: match.rating,
      feedback: match.feedback || null,
      ratedBy: match.ratedBy || task.ratedBy || null,
      ratedAt: match.ratedAt || task.ratedAt || task.completedAt || task.updatedAt || null,
    };
  }

  if (typeof task.rating !== 'number' || task.rating <= 0) {
    return null;
  }

  const completerId = task.ratedUser
    ? (task.ratedUser._id || task.ratedUser).toString()
    : task.delegatedTo
    ? (task.delegatedTo._id || task.delegatedTo).toString()
    : task.assignedTo
    ? (task.assignedTo._id || task.assignedTo).toString()
    : null;

  if (completerId !== userId) {
    return null;
  }

  return {
    rating: task.rating,
    feedback: task.feedback || null,
    ratedBy: task.ratedBy || null,
    ratedAt: task.ratedAt || task.completedAt || task.updatedAt || null,
  };
};
