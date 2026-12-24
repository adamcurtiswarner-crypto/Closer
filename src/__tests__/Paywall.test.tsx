jest.mock('@/services/analytics', () => ({ logEvent: jest.fn() }));

const mockRouterPush = jest.fn();
const mockRouterReplace = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockRouterPush, replace: mockRouterReplace, back: jest.fn() }),
}));

import React from 'react';
import { render, fireEvent, act, waitFor } from '@testing-library/react-native';
import { Paywall } from '../components/Paywall';
import { logEvent } from '@/services/analytics';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      const en = require('../i18n/locales/en.json');
      const value = key
        .split('.')
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], en);
      if (typeof value !== 'string') return key;
      return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
        String(opts?.[name] ?? '')
      );
    },
  }),
}));

jest.mock('@/components/Icon', () => {
  const { View } = require('react-native');
  return { Icon: (props: Record<string, unknown>) => <View {...props} /> };
});

jest.mock('@/components/ToneShapes', () => {
  const { View } = require('react-native');
  return { ToneShapes: (props: Record<string, unknown>) => <View {...props} /> };
});

const mockUseSubscription = jest.fn();
jest.mock('@/hooks/useSubscription', () => ({
  useSubscription: () => mockUseSubscription(),
}));

const annualPackage = { identifier: '$rc_annual', product: { priceString: '$49.99' } };
const monthlyPackage = { identifier: '$rc_monthly', product: { priceString: '$9.99' } };

function subscriptionState(overrides: Record<string, unknown> = {}) {
  return {
    isPremium: false,
    isLoading: false,
    offering: null,
    offeringError: false,
    refreshOffering: jest.fn(),
    purchase: jest.fn().mockResolvedValue(false),
    restore: jest.fn().mockResolvedValue(false),
    ...overrides,
  };
}

function loadedState(overrides: Record<string, unknown> = {}) {
  return subscriptionState({
    offering: { annual: annualPackage, monthly: monthlyPackage },
    ...overrides,
  });
}

describe('Paywall', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('loading state (offering not yet available)', () => {
    it('renders skeleton placeholders instead of prices or a washed CTA', () => {
      mockUseSubscription.mockReturnValue(subscriptionState());
      const { getByTestId, queryByText } = render(
        <Paywall visible onClose={jest.fn()} />
      );

      expect(getByTestId('paywall-plans-loading')).toBeTruthy();
      expect(getByTestId('paywall-cta-loading')).toBeTruthy();
      expect(queryByText('Start your 14-day free trial')).toBeNull();
      expect(queryByText(/\$49\.99/)).toBeNull();
      expect(queryByText(/\$9\.99/)).toBeNull();
    });

    it('keeps restore purchases and not now available', () => {
      mockUseSubscription.mockReturnValue(subscriptionState());
      const { getByText } = render(<Paywall visible onClose={jest.fn()} />);

      expect(getByText('Restore purchases')).toBeTruthy();
      expect(getByText('Not now')).toBeTruthy();
    });

    it('falls into the failure state after the 8s timeout', () => {
      mockUseSubscription.mockReturnValue(subscriptionState());
      const { getByTestId, getByText, queryByTestId } = render(
        <Paywall visible onClose={jest.fn()} />
      );

      expect(queryByTestId('paywall-error')).toBeNull();

      act(() => {
        jest.advanceTimersByTime(8000);
      });

      expect(getByTestId('paywall-error')).toBeTruthy();
      expect(getByText("Plans aren't loading right now.")).toBeTruthy();
      expect(queryByTestId('paywall-plans-loading')).toBeNull();
    });
  });

  describe('loaded state', () => {
    it('renders the trial CTA with subline and package prices', () => {
      mockUseSubscription.mockReturnValue(loadedState());
      const { getByText, queryByTestId } = render(
        <Paywall visible onClose={jest.fn()} />
      );

      expect(getByText('Start your 14-day free trial')).toBeTruthy();
      expect(getByText('then $49.99/year, cancel anytime')).toBeTruthy();
      expect(getByText('$49.99/year')).toBeTruthy();
      expect(getByText('$9.99/month')).toBeTruthy();
      expect(getByText('Billed monthly')).toBeTruthy();
      expect(
        getByText('One subscription. Both of you. Your partner unlocks automatically.')
      ).toBeTruthy();
      expect(getByText('Unlimited follow-ups that go deeper when it matters')).toBeTruthy();
      expect(queryByTestId('paywall-plans-loading')).toBeNull();
      expect(queryByTestId('paywall-error')).toBeNull();
    });

    it('does not list the free daily question as a Premium feature', () => {
      mockUseSubscription.mockReturnValue(loadedState());
      const { queryByText } = render(<Paywall visible onClose={jest.fn()} />);

      expect(queryByText('A new question for the two of you, every day')).toBeNull();
    });

    it('falls back to constant prices when the package has no priceString', () => {
      mockUseSubscription.mockReturnValue(
        loadedState({ offering: { annual: { product: {} }, monthly: null } })
      );
      const { getByText } = render(<Paywall visible onClose={jest.fn()} />);

      expect(getByText('$49.99/year')).toBeTruthy();
      expect(getByText('$9.99/month')).toBeTruthy();
    });

    /**
     * The trial is ANNUAL-ONLY (CEO decision 2026-11-21, matching the last
     * recorded App Store Connect configuration). Showing "free trial" on a
     * plan that has none is a guideline 3.1.2 accuracy problem, so the CTA
     * and the subline both change with the selected plan.
     */
    it('drops the trial language when the monthly plan is selected', () => {
      mockUseSubscription.mockReturnValue(loadedState());
      const { getByText, queryByText } = render(<Paywall visible onClose={jest.fn()} />);

      fireEvent.press(getByText('$9.99/month'));

      expect(getByText('Start Premium')).toBeTruthy();
      expect(queryByText('Start your 14-day free trial')).toBeNull();
      expect(getByText('$9.99/month, cancel anytime')).toBeTruthy();
      expect(queryByText('then $9.99/month, cancel anytime')).toBeNull();
    });

    it('keeps the trial language on the annual plan', () => {
      mockUseSubscription.mockReturnValue(loadedState());
      const { getByText } = render(<Paywall visible onClose={jest.fn()} />);

      expect(getByText('Start your 14-day free trial')).toBeTruthy();
      expect(getByText('then $49.99/year, cancel anytime')).toBeTruthy();
    });

    it('purchases the selected package on CTA press', async () => {
      const state = loadedState();
      mockUseSubscription.mockReturnValue(state);
      const { getByText } = render(<Paywall visible onClose={jest.fn()} />);

      fireEvent.press(getByText('Start your 14-day free trial'));
      await waitFor(() => expect(state.purchase).toHaveBeenCalledWith(annualPackage));
    });

    it('triggers restore on restore press', async () => {
      const state = loadedState();
      mockUseSubscription.mockReturnValue(state);
      const { getByText } = render(<Paywall visible onClose={jest.fn()} />);

      fireEvent.press(getByText('Restore purchases'));
      await waitFor(() => expect(state.restore).toHaveBeenCalled());
    });

    it('closes without logging paywall_dismissed after a successful purchase', async () => {
      const state = loadedState({ purchase: jest.fn().mockResolvedValue(true) });
      mockUseSubscription.mockReturnValue(state);
      const onClose = jest.fn();
      const { getByText } = render(
        <Paywall visible onClose={onClose} source="explore_send" />
      );

      fireEvent.press(getByText('Start your 14-day free trial'));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(logEvent).not.toHaveBeenCalledWith(
        'paywall_dismissed',
        expect.anything()
      );
    });

    it('closes without logging paywall_dismissed after a successful restore', async () => {
      const state = loadedState({ restore: jest.fn().mockResolvedValue(true) });
      mockUseSubscription.mockReturnValue(state);
      const onClose = jest.fn();
      const { getByText } = render(
        <Paywall visible onClose={onClose} source="settings" />
      );

      fireEvent.press(getByText('Restore purchases'));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(logEvent).not.toHaveBeenCalledWith(
        'paywall_dismissed',
        expect.anything()
      );
    });

    it('locks the CTA against a double tap while purchase is in flight', async () => {
      let resolvePurchase: (value: boolean) => void = () => {};
      const purchase = jest.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolvePurchase = resolve;
          })
      );
      mockUseSubscription.mockReturnValue(loadedState({ purchase }));
      const { getByText, getByTestId } = render(
        <Paywall visible onClose={jest.fn()} />
      );

      fireEvent.press(getByText('Start your 14-day free trial'));
      fireEvent.press(getByTestId('paywall-cta'));
      expect(purchase).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolvePurchase(false);
      });
    });

    it('wraps the sheet in a ScrollView so CTA and legal links stay reachable', () => {
      mockUseSubscription.mockReturnValue(loadedState());
      const { getByTestId } = render(<Paywall visible onClose={jest.fn()} />);
      expect(getByTestId('paywall-scroll')).toBeTruthy();
      expect(getByTestId('paywall-terms')).toBeTruthy();
      expect(getByTestId('paywall-privacy')).toBeTruthy();
    });

    it('calls onClose from not now', () => {
      mockUseSubscription.mockReturnValue(loadedState());
      const onClose = jest.fn();
      const { getByText } = render(<Paywall visible onClose={onClose} />);

      fireEvent.press(getByText('Not now'));
      expect(onClose).toHaveBeenCalled();
    });

    // 3.1.2: auto-renewal disclosure + tappable legal links on the paywall
    it('shows the renewal disclosure and working legal links', () => {
      mockUseSubscription.mockReturnValue(loadedState());
      const onClose = jest.fn();
      const { getByText, getByTestId } = render(
        <Paywall visible onClose={onClose} />
      );

      expect(getByText(/Renews automatically until cancelled/)).toBeTruthy();

      fireEvent.press(getByTestId('paywall-terms'));
      expect(onClose).toHaveBeenCalled();
      expect(mockRouterPush).toHaveBeenCalledWith('/(app)/terms-of-service');

      fireEvent.press(getByTestId('paywall-privacy'));
      expect(mockRouterPush).toHaveBeenCalledWith('/(app)/privacy-policy');
    });
  });

  describe('analytics', () => {
    it('logs paywall_shown with its source when presented', () => {
      mockUseSubscription.mockReturnValue(loadedState());
      render(<Paywall visible onClose={jest.fn()} source="pairing_complete" />);

      expect(logEvent).toHaveBeenCalledWith('paywall_shown', {
        source: 'pairing_complete',
      });
    });

    it('does not log paywall_shown while hidden', () => {
      mockUseSubscription.mockReturnValue(loadedState());
      render(<Paywall visible={false} onClose={jest.fn()} source="follow_up" />);

      expect(logEvent).not.toHaveBeenCalled();
    });

    it('logs paywall_dismissed on not now and still closes', () => {
      mockUseSubscription.mockReturnValue(loadedState());
      const onClose = jest.fn();
      const { getByText } = render(
        <Paywall visible onClose={onClose} source="explore_send" />
      );

      fireEvent.press(getByText('Not now'));
      expect(logEvent).toHaveBeenCalledWith('paywall_dismissed', {
        source: 'explore_send',
      });
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('failure state', () => {
    it('shows the quiet error message with retry and keeps restore visible', () => {
      const state = subscriptionState({ offeringError: true });
      mockUseSubscription.mockReturnValue(state);
      const { getByTestId, getByText, queryByText, queryByTestId } = render(
        <Paywall visible onClose={jest.fn()} />
      );

      expect(getByTestId('paywall-error')).toBeTruthy();
      expect(getByText("Plans aren't loading right now.")).toBeTruthy();
      expect(getByText('Restore purchases')).toBeTruthy();
      expect(queryByText('Start your 14-day free trial')).toBeNull();
      expect(queryByTestId('paywall-cta-loading')).toBeNull();

      fireEvent.press(getByText('Try again'));
      expect(state.refreshOffering).toHaveBeenCalled();
    });
  });
});
