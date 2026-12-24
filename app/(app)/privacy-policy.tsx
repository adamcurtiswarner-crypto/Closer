import React from 'react';
import { View, Text, ScrollView, StyleSheet, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Icon } from '@/components';
import { colors, radius, spacing, typography } from '@/config/theme';

export default function PrivacyPolicyScreen() {
  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backButton}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Icon name="arrow-left" size="md" color={colors.accent.primary} />
        </TouchableOpacity>
        <Text style={styles.title}>Privacy Policy</Text>
      </View>

      <ScrollView style={styles.scrollView} contentContainerStyle={styles.content}>
        <Text style={styles.updated}>Last updated: December 24, 2026</Text>

        <Text style={styles.body}>
          Stoke is a relationship app that helps two partners stay connected through
          one question a day. Stoke is operated by Omnific Collective, LLC. The full
          policy is at stoke.llc/privacy.
        </Text>

        <Text style={styles.sectionTitle}>What We Collect</Text>
        <Text style={styles.body}>
          We collect your email address, display name, what you call your partner,
          optional relationship details, your answers to the daily question (rating,
          note, and any photo), reactions, clarify exchanges, Explore questions, and
          the invite code that links you with your partner. We also collect first-party
          usage events, timezone and locale, a push token if you allow notifications,
          and crash diagnostics.
        </Text>

        <Text style={styles.sectionTitle}>What We Do Not Collect</Text>
        <Text style={styles.body}>
          No location. No contacts. No calendar access (we never request or read your
          calendar). No voice notes. No advertising identifiers, no session replay,
          and no third-party tracking pixels.
        </Text>

        <Text style={styles.sectionTitle}>How Your Partner Sees Your Information</Text>
        <Text style={styles.body}>
          Your rating, note, and any photo on the daily question stay hidden from your
          partner until both of you have responded. After that, ratings, notes, photos,
          reactions, and clarify exchanges are shared. How a reveal felt (warm, okay,
          hard) is never shown to your partner.
        </Text>

        <Text style={styles.sectionTitle}>How We Use Your Data</Text>
        <Text style={styles.body}>
          Your data is used to run the app: delivering the daily question, sealing and
          revealing both answers, follow-up conversations, the Hearth, notifications
          you have allowed, subscription status, and fixing the app when it breaks.
          We do not sell your data or share it for advertising.
        </Text>

        <Text style={styles.sectionTitle}>Artificial Intelligence</Text>
        <Text style={styles.body}>
          Your answers are never sent to an AI service. We use Anthropic's Claude for
          one job only: writing new questions for the library, from our own existing
          questions.
        </Text>

        <Text style={styles.sectionTitle}>Safety</Text>
        <Text style={styles.body}>
          Stoke checks written responses and clarify exchanges for crisis language and
          quietly surfaces professional resources when detected. This check runs on
          your device and on our servers. It is not reported to any outside party, and
          the matched text is not stored separately or sent anywhere beyond the couple.
          Stoke is not therapy, counseling, or crisis intervention.
        </Text>

        <Text style={styles.sectionTitle}>Push Notifications</Text>
        <Text style={styles.body}>
          Scheduled notifications — your daily question and weekly recap — respect
          your local waking hours (8 AM to 9 PM). Real-time partner activity alerts
          (when your partner answers, reacts, or asks a clarify question) are delivered
          when the action happens. You can turn notifications off at any time. Signing
          out removes that device's push token from our servers.
        </Text>

        <Text style={styles.sectionTitle}>How We Share Information</Text>
        <Text style={styles.body}>
          With your partner, as described above. Otherwise only with service providers:
          Google Firebase and Google Cloud; Expo Push Service and Apple Push
          Notification service (push requests include your device push token and the
          notification text, which may include display names and the text of an Explore
          question sent by your partner, never your written answers or ratings); Apple
          App Store and RevenueCat; Anthropic for library questions only; and Sentry
          for crash reports.
        </Text>

        <Text style={styles.sectionTitle}>Data Storage</Text>
        <Text style={styles.body}>
          Your data is stored on Google Cloud (Firebase) infrastructure in the United
          States, protected in transit via TLS and at rest via Google's default
          encryption. There is no additional field-level or end-to-end encryption.
        </Text>

        <Text style={styles.sectionTitle}>Retention and Deletion</Text>
        <Text style={styles.body}>
          Delete your account from the app. Your sign-in is deactivated immediately,
          your couple is unlinked, and your account record, answers, clarify exchanges,
          and uploaded photos are permanently purged from our active systems within 30
          days. You can also clear your written answers without deleting your account
          (Anonymize in Profile). That replaces your written notes and clarify
          exchanges with [removed] and deletes attached response photos, while keeping
          your account and numeric ratings intact.
        </Text>
        <Text style={styles.body}>
          First-party usage events older than 90 days move into our Google Cloud
          analytics warehouse. Those records contain event names, timestamps, and
          device metadata — never your name, email address, answer text, or internal
          account or couple identifiers. Server error logs are deleted after 30 days.
          If you unpair, your former partner immediately loses access to your answers,
          photos, and the shared history.
        </Text>

        <Text style={styles.sectionTitle}>Your Choices</Text>
        <Text style={styles.body}>
          You can export a copy of your data from the app once per 24 hours, delete
          your account, anonymize written answers, unpair, and turn notifications off.
          Depending on where you live, you may have additional rights under the GDPR
          or the CCPA/CPRA. We do not sell your personal information.
        </Text>

        <Text style={styles.sectionTitle}>Children</Text>
        <Text style={styles.body}>
          Stoke is for adults. You must be 18 or older to use it.
        </Text>

        <Text style={styles.sectionTitle}>Contact</Text>
        <Text style={styles.body}>
          For privacy questions or data requests, contact us at privacy@stoke.llc,
          Omnific Collective, LLC.
        </Text>

        <View style={styles.bottomSpacer} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface.background,
  },
  header: {
    paddingHorizontal: spacing.screen,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: radius.full,
    backgroundColor: colors.accent.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.smd,
  },
  title: {
    ...typography.display,
    color: colors.text.primary,
  },
  scrollView: {
    flex: 1,
  },
  content: {
    paddingHorizontal: spacing.screen,
  },
  updated: {
    ...typography.caption,
    color: colors.text.muted,
    marginBottom: spacing.lg,
  },
  sectionTitle: {
    ...typography.heading,
    color: colors.text.primary,
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
  },
  body: {
    ...typography.body,
    color: colors.text.secondary,
    marginBottom: spacing.sm,
  },
  bottomSpacer: {
    height: spacing.xxl,
  },
});
