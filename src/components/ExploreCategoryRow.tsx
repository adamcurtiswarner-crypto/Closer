import React from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { EXPLORE_COLLECTIONS } from '@/config/exploreCollections';
import { Icon } from '@/components/Icon';
import { colors, radius, spacing, typography } from '@config/theme';
import { logEvent } from '@/services/analytics';

export function ExploreCategoryRow() {
  const router = useRouter();
  const { t } = useTranslation();

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>{t('explore.promptsHeading')}</Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
      >
        {EXPLORE_COLLECTIONS.map((coll) => (
          <Pressable
            key={coll.id}
            style={styles.chip}
            onPress={() => {
              logEvent('explore_category_tapped', { collection: coll.id });
              router.push(`/(app)/explore?collection=${coll.id}`);
            }}
            accessibilityRole="button"
            accessibilityLabel={coll.label}
          >
            <Icon name={coll.icon} size={18} color={colors.accent.primary} />
            <Text style={styles.chipLabel}>{coll.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: spacing.lg, marginBottom: spacing.sm },
  heading: {
    ...typography.eyebrow,
    color: colors.text.secondary,
    marginBottom: spacing.smd,
    paddingHorizontal: spacing.screen,
  },
  row: { paddingHorizontal: spacing.md, gap: spacing.smd },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.smd,
    borderRadius: radius.pill,
    backgroundColor: colors.surface.card,
    borderWidth: 1.5,
    borderColor: colors.border.default,
    gap: spacing.sm,
  },
  chipLabel: {
    ...typography.caption,
    color: colors.text.secondary,
  },
});
