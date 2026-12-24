import React from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  Alert,
  Share,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { format } from 'date-fns';
import { useTranslation } from 'react-i18next';
import { useCouple, usePendingInvite, useCreateInvite, useCancelInvite, useDisconnectPartner } from '@/hooks/useCouple';
import { usePartner } from '@/hooks/usePartner';
import { getShareMessage } from '@/config/app';
import { copyInviteToClipboard } from '@/utils/inviteLink';

import { colors, spacing, typography } from '@/config/theme';
interface PartnershipSectionProps {
  sectionTitleStyle: object;
  sectionStyle: object;
  rowStyle: object;
  lastRowStyle: object;
  rowLabelStyle: object;
  rowValueStyle: object;
  dangerTextStyle: object;
}

export function PartnershipSection({
  sectionTitleStyle,
  sectionStyle,
  rowStyle,
  lastRowStyle,
  rowLabelStyle,
  rowValueStyle,
  dangerTextStyle,
}: PartnershipSectionProps) {
  const { t } = useTranslation();
  const { data: couple, isLoading: coupleLoading } = useCouple();
  const { data: partner, isLoading: partnerLoading } = usePartner();
  const { data: pendingInvite, isLoading: inviteLoading } = usePendingInvite();
  const createInvite = useCreateInvite();
  const cancelInvite = useCancelInvite();
  const disconnectPartner = useDisconnectPartner();

  const isLoading = coupleLoading || partnerLoading || inviteLoading;

  const handleCreateInvite = async () => {
    try {
      const result = await createInvite.mutateAsync();
      // Share the invite
      void copyInviteToClipboard(result.code);
      await Share.share({
        message: result.shareMessage,
      });
    } catch (error: any) {
      Alert.alert(t('partnership.createInviteFailedTitle'), t('partnership.actionFailedBody'));
    }
  };

  const handleShareInvite = async () => {
    if (!pendingInvite) return;
    try {
      void copyInviteToClipboard(pendingInvite.code);
      await Share.share({
        message: getShareMessage(pendingInvite.code),
      });
    } catch (error) {
      // User cancelled share
    }
  };

  const handleCancelInvite = () => {
    Alert.alert(
      t('partnership.cancelInviteTitle'),
      t('partnership.cancelInviteBody'),
      [
        { text: t('partnership.keepInvite'), style: 'cancel' },
        {
          text: t('partnership.cancelInvite'),
          style: 'destructive',
          onPress: async () => {
            try {
              await cancelInvite.mutateAsync();
            } catch (error: any) {
              Alert.alert(t('partnership.cancelInviteFailedTitle'), t('partnership.actionFailedBody'));
            }
          },
        },
      ]
    );
  };

  const handleDisconnect = () => {
    Alert.alert(
      t('partnership.disconnectTitle'),
      t('partnership.disconnectBody'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('partnership.disconnect'),
          style: 'destructive',
          onPress: async () => {
            try {
              await disconnectPartner.mutateAsync();
            } catch (error: any) {
              Alert.alert(t('partnership.disconnectFailedTitle'), t('partnership.actionFailedBody'));
            }
          },
        },
      ]
    );
  };

  if (isLoading) {
    return (
      <>
        <Text style={sectionTitleStyle}>{t('partnership.title')}</Text>
        <View style={[sectionStyle, styles.loadingContainer]}>
          <ActivityIndicator color={colors.accent.primary} />
        </View>
      </>
    );
  }

  // State 1: Connected to partner
  if (couple?.status === 'active' && partner) {
    // Mask Apple private relay emails for display
    const isPrivateRelay = partner.email.includes('privaterelay.appleid.com');
    const emailDisplay = isPrivateRelay ? t('partnership.signedInWithApple') : partner.email;

    return (
      <>
        <Text style={sectionTitleStyle}>{t('partnership.title')}</Text>
        <View style={sectionStyle}>
          <View style={rowStyle}>
            <Text style={rowLabelStyle}>{t('partnership.partner')}</Text>
            <Text style={rowValueStyle}>
              {partner.displayName || t('common.notSet')}
            </Text>
          </View>
          <View style={rowStyle}>
            <Text style={rowLabelStyle}>{t('partnership.account')}</Text>
            <Text style={[rowValueStyle, styles.emailText]} numberOfLines={1}>
              {emailDisplay}
            </Text>
          </View>
          {couple.linkedAt && (
            <View style={rowStyle}>
              <Text style={rowLabelStyle}>{t('partnership.connectedSince')}</Text>
              <Text style={rowValueStyle}>
                {format(couple.linkedAt, 'MMM d, yyyy')}
              </Text>
            </View>
          )}
          <TouchableOpacity
            style={[rowStyle, lastRowStyle]}
            onPress={handleDisconnect}
            disabled={disconnectPartner.isPending}
          >
            <Text style={dangerTextStyle}>
              {disconnectPartner.isPending ? t('partnership.disconnecting') : t('partnership.disconnectPartner')}
            </Text>
          </TouchableOpacity>
        </View>
      </>
    );
  }

  // State 2: Has pending invite
  if (pendingInvite) {
    return (
      <>
        <Text style={sectionTitleStyle}>{t('partnership.title')}</Text>
        <View style={sectionStyle}>
          <View style={rowStyle}>
            <Text style={rowLabelStyle}>{t('partnership.inviteCode')}</Text>
            <Text style={[rowValueStyle, styles.codeText]}>{pendingInvite.code}</Text>
          </View>
          <TouchableOpacity style={rowStyle} onPress={handleShareInvite}>
            <Text style={rowLabelStyle}>{t('partnership.shareInvite')}</Text>
            <Text style={styles.actionText}>{t('partnership.share')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[rowStyle, lastRowStyle]}
            onPress={handleCancelInvite}
            disabled={cancelInvite.isPending}
          >
            <Text style={dangerTextStyle}>
              {cancelInvite.isPending ? t('partnership.cancelling') : t('partnership.cancelInvite')}
            </Text>
          </TouchableOpacity>
        </View>
      </>
    );
  }

  // State 3: No partner, no invite
  return (
    <>
      <Text style={sectionTitleStyle}>{t('partnership.title')}</Text>
      <View style={sectionStyle}>
        <TouchableOpacity
          style={[rowStyle, lastRowStyle]}
          onPress={handleCreateInvite}
          disabled={createInvite.isPending}
        >
          <Text style={rowLabelStyle}>
            {createInvite.isPending ? t('partnership.creatingInvite') : t('partnership.invitePartner')}
          </Text>
          <Text style={styles.actionText}>+</Text>
        </TouchableOpacity>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  loadingContainer: {
    padding: spacing.lg,
    alignItems: 'center',
  },
  codeText: {
    ...typography.codeInline,
  },
  actionText: {
    ...typography.body,
    color: colors.accent.primary,
  },
  emailText: {
    ...typography.bodySm,
  },
});
