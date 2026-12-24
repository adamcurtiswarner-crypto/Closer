import { useQuery } from '@tanstack/react-query';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { format } from 'date-fns';
import { db } from '@/config/firebase';
import { logger } from '@/utils/logger';
import { useAuth } from './useAuth';

/**
 * Track free-tier usage: how many follow-ups the couple has completed
 * (all time) and how many explore sends they have initiated this month.
 * Both counts come from Firestore — no local state to drift.
 *
 * Follow-ups are identified by `assignment_kind == 'follow_up'`, matching
 * `functions/src/followUps.ts` and the existing composite index
 * (couple_id, assignment_kind, status). The older `source == 'follow_up'`
 * filter had no matching index, so the query failed and callers treated
 * missing counts as zero — silently granting unlimited free usage.
 */
export function useFreeUsage() {
  const { user } = useAuth();
  const coupleId = user?.coupleId;
  const currentMonth = format(new Date(), 'yyyy-MM');

  return useQuery({
    queryKey: ['freeUsage', coupleId, currentMonth],
    queryFn: async () => {
      if (!coupleId) return { followUpsCompleted: 0, exploreSendsThisMonth: 0 };

      try {
        // Count completed follow-up assignments (all time)
        const followUpSnap = await getDocs(
          query(
            collection(db, 'prompt_assignments'),
            where('couple_id', '==', coupleId),
            where('assignment_kind', '==', 'follow_up'),
            where('status', '==', 'completed')
          )
        );

        // Count explore sends this calendar month
        const monthStart = `${currentMonth}-01`;
        const monthEnd = `${currentMonth}-31`;
        const exploreSnap = await getDocs(
          query(
            collection(db, 'prompt_assignments'),
            where('couple_id', '==', coupleId),
            where('source', '==', 'explore'),
            where('assigned_date', '>=', monthStart),
            where('assigned_date', '<=', monthEnd)
          )
        );

        return {
          followUpsCompleted: followUpSnap.size,
          exploreSendsThisMonth: exploreSnap.size,
        };
      } catch (error) {
        // Surface the failure so callers can fail closed. Swallowing it
        // here would look like zero usage and reopen every free gate.
        logger.reportQueryDenied('useFreeUsage', error);
        throw error;
      }
    },
    enabled: !!coupleId,
    staleTime: 2 * 60 * 1000,
    // A missing index or permission error will not heal on retry. Surface
    // it immediately so callers can fail closed instead of treating the
    // unresolved query as zero usage.
    retry: false,
  });
}
