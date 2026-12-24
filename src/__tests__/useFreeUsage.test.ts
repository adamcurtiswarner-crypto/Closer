/**
 * Free-usage queries feed the premium gates. A failed query used to leave
 * counts undefined, and premiumGates treated missing counts as zero — which
 * silently granted unlimited free follow-ups and explore sends.
 */

jest.mock('firebase/firestore', () => ({
  collection: jest.fn((_db: unknown, name: string) => ({ __collection: name })),
  query: jest.fn((ref: unknown, ...filters: unknown[]) => ({ ref, filters })),
  where: jest.fn((field: string, op: string, value: unknown) => ({ field, op, value })),
  getDocs: jest.fn(),
}));

jest.mock('@/config/firebase', () => ({ db: {} }));

const mockReportQueryDenied = jest.fn();
jest.mock('@/utils/logger', () => ({
  logger: {
    reportQueryDenied: (...args: unknown[]) => mockReportQueryDenied(...args),
    warn: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
  },
}));

jest.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', coupleId: 'couple-1' } }),
}));

import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getDocs, where } from 'firebase/firestore';
import { useFreeUsage } from '@/hooks/useFreeUsage';
import { premiumGates } from '@/utils/premiumGates';

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
}

describe('useFreeUsage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('counts completed follow-ups by assignment_kind, not source', async () => {
    (getDocs as jest.Mock)
      .mockResolvedValueOnce({ size: 2 })
      .mockResolvedValueOnce({ size: 1 });

    const { result } = renderHook(() => useFreeUsage(), { wrapper: createWrapper() });
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(where).toHaveBeenCalledWith('assignment_kind', '==', 'follow_up');
    expect(where).not.toHaveBeenCalledWith('source', '==', 'follow_up');
    expect(where).toHaveBeenCalledWith('source', '==', 'explore');
    expect(result.current.data).toEqual({
      followUpsCompleted: 2,
      exploreSendsThisMonth: 1,
    });
  });

  it('surfaces query errors instead of returning zero usage', async () => {
    (getDocs as jest.Mock).mockRejectedValue(new Error('missing index'));

    const { result } = renderHook(() => useFreeUsage(), { wrapper: createWrapper() });
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 3000 });

    expect(result.current.data).toBeUndefined();
    expect(mockReportQueryDenied).toHaveBeenCalledWith(
      'useFreeUsage',
      expect.any(Error)
    );

    // Callers must fail closed: a query error is not "zero used".
    const gates = premiumGates({
      gatesEnabled: true,
      isPremium: false,
      followUpsCompleted: result.current.data?.followUpsCompleted,
      exploreSendsThisMonth: result.current.data?.exploreSendsThisMonth,
      usageUnavailable: result.current.isError,
    });
    expect(gates.followUpLocked).toBe(true);
    expect(gates.exploreSendLocked).toBe(true);
  });
});
