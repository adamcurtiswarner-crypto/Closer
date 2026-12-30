import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  TextInput,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  TouchableOpacity,
  Pressable,
  Keyboard,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import Animated, {
  FadeIn,
  FadeInUp,
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { hapticImpact, hapticNotification, NotificationFeedbackType } from '@utils/haptics';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getCategoryByType } from '@/config/promptCategories';
import { EXPLORE_COLLECTIONS, getCollectionById } from '@/config/exploreCollections';
import {
  usePromptsByCategory,
  usePromptsByCollection,
  useExploreAssignments,
  useStartExplorePrompt,
  useExploreResponses,
  useCompletionReactions,
  isLiveExploreAssignment,
  ExplorePrompt,
  ExploreAssignment,
  NoCoupleLinkedError,
} from '@/hooks/useExplorePrompts';
import { useSubmitResponse } from '@/hooks/usePrompt';
import { useReaction, type ReactionValue } from '@/hooks/useReaction';
import { useAuth } from '@/hooks/useAuth';
import { usePartner } from '@/hooks/usePartner';
import { usePersonalize } from '@/hooks/usePersonalize';
import { useSubscription } from '@/hooks/useSubscription';
import { useFreeUsage } from '@/hooks/useFreeUsage';
import { FEATURES } from '@/config/features';
import { premiumGates } from '@/utils/premiumGates';
import { Icon } from '@/components/Icon';
import { CompletionMoment } from '@/components/CompletionMoment';
import { Paywall } from '@/components/Paywall';
import { ToneShapes } from '@/components/ToneShapes';
import { ScaleSlider } from '@/components/ScaleSlider';
import { QueryError } from '@/components/QueryError';
import { Skeleton } from '@/components/Skeleton';
import { SafetyResources } from '@/components/SafetyResources';
import { ExploreRevisit } from '@/components/ExploreRevisit';
import { logEvent } from '@/services/analytics';
import { useTranslation } from 'react-i18next';
import { colors, radius, shadow, spacing, typography } from '@/config/theme';
import { DEFAULT_SCALE_CONFIG } from '@/utils/scale';

type ScreenMode = 'browse' | 'responding';

export default function ExploreScreen() {
  const {
    category: initialCategory,
    collection: initialCollection,
    assignmentId: paramAssignmentId,
    promptId: paramPromptId,
  } = useLocalSearchParams<{
    category?: string;
    collection?: string;
    assignmentId?: string;
    promptId?: string;
  }>();
  const router = useRouter();

  const routedCollection =
    typeof initialCollection === 'string' && getCollectionById(initialCollection)
      ? initialCollection
      : null;
  const [selectedCollection, setSelectedCollection] = useState(
    initialCategory ? null : routedCollection ?? EXPLORE_COLLECTIONS[0].id
  );
  // Legacy: if routed with a category param (from Us grid tap), use category query
  const [selectedCategory, setSelectedCategory] = useState(initialCategory || null);

  useEffect(() => {
    if (typeof initialCollection === 'string' && getCollectionById(initialCollection)) {
      setSelectedCollection(initialCollection);
      setSelectedCategory(null);
    }
  }, [initialCollection]);
  const [mode, setMode] = useState<ScreenMode>('browse');
  const [activePrompt, setActivePrompt] = useState<ExplorePrompt | null>(null);
  const [activeAssignmentId, setActiveAssignmentId] = useState<string | null>(null);
  const [responseText, setResponseText] = useState('');
  const [scaleValue, setScaleValue] = useState<number | null>(null);
  // Sealed-waiting re-read of MY OWN answer (partial assignments only) —
  // completed assignments open the reveal sheet instead.
  const [viewingAssignmentId, setViewingAssignmentId] = useState<string | null>(null);
  // Completed assignment currently open in the reveal sheet (CompletionMoment).
  const [revealAssignmentId, setRevealAssignmentId] = useState<string | null>(null);
  // Safety off-ramp: set once per submission whose text matched the safety lexicon
  const [showSafetyResources, setShowSafetyResources] = useState(false);
  // Quiet inline notice on the respond action when no couple is linked yet
  const [linkNoticePromptId, setLinkNoticePromptId] = useState<string | null>(null);
  // Premium gate (SEV-0 #8): browsing is free, ANSWERING a question the
  // partner sent is always free; initiating a send is premium.
  const [showPaywall, setShowPaywall] = useState(false);

  const { t } = useTranslation();
  const { user } = useAuth();
  const { isPremium, isLoading: premiumLoading } = useSubscription();
  const { data: freeUsage, isError: freeUsageError } = useFreeUsage();
  const { data: partner } = usePartner();
  const partnerName = partner?.displayName || t('explore.partnerFallback');
  // Display-time only: {partner}/{me} tokens render with real first names here,
  // while every write (useStartExplorePrompt copies prompt_text into the
  // assignment) keeps the canonical tokenized text.
  const personalize = usePersonalize();
  // Use collection query when browsing collections, category query when routed from Us grid
  const collectionQuery = usePromptsByCollection(selectedCategory ? null : selectedCollection);
  const categoryQuery = usePromptsByCategory(selectedCategory);
  const activeQuery = selectedCategory ? categoryQuery : collectionQuery;
  const prompts = activeQuery.data;
  const isLoading = activeQuery.isLoading;
  const promptsFailed = activeQuery.isError;
  const refetchPrompts = activeQuery.refetch;
  const { data: assignments } = useExploreAssignments();
  // Completed explore assignments for the Revisit section
  const completedAssignments = React.useMemo(
    () => (assignments ?? [])
      .filter((a) => a.status === 'completed')
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)),
    [assignments]
  );
  const startExplore = useStartExplorePrompt();
  const submitResponse = useSubmitResponse();
  const viewingAssignment = assignments?.find((a) => a.id === viewingAssignmentId) ?? null;
  const {
    data: viewingResponses,
    isLoading: responsesLoading,
    isError: responsesFailed,
    refetch: refetchResponses,
  } = useExploreResponses(viewingAssignmentId, viewingAssignment?.status);

  // ─── Reveal sheet data (completed assignments get the CompletionMoment) ───
  const revealAssignment = assignments?.find((a) => a.id === revealAssignmentId) ?? null;
  const {
    data: revealResponses,
    isLoading: revealLoading,
    isError: revealFailed,
    refetch: refetchReveal,
  } = useExploreResponses(revealAssignmentId, revealAssignment?.status);
  // Completion doc id = assignment id — same convention as the daily reveal.
  const { data: revealReactions } = useCompletionReactions(revealAssignmentId);
  const reaction = useReaction();
  const myRevealResponse = revealResponses?.find((r) => r.isCurrentUser) ?? null;
  const partnerRevealResponse = revealResponses?.find((r) => !r.isCurrentUser) ?? null;
  const myReaction = user?.id
    ? ((revealReactions?.[user.id] ?? null) as ReactionValue | null)
    : null;
  const partnerReaction = user?.id
    ? ((Object.entries(revealReactions ?? {}).find(([k]) => k !== user.id)?.[1] ??
        null) as ReactionValue | null)
    : null;

  const submitScale = useSharedValue(1);
  const submitAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: submitScale.value }],
  }));

  const currentCategory = selectedCategory
    ? getCategoryByType(selectedCategory)
    : null;
  const currentCollection = selectedCollection
    ? getCollectionById(selectedCollection)
    : null;
  // Unified display info for the hero section
  const heroLabel = currentCategory?.label ?? currentCollection?.label ?? '';
  const heroDescription = currentCategory?.description ?? currentCollection?.description ?? '';
  const heroIcon = currentCategory?.icon ?? currentCollection?.icon ?? 'compass';

  // The live (non-expired) explore assignment for a prompt, if any —
  // expired ones behave as if the prompt was never started.
  function getAssignmentForPrompt(promptId: string): ExploreAssignment | undefined {
    return assignments?.find((a) => a.promptId === promptId && isLiveExploreAssignment(a));
  }

  // Deep-link entry (partner-question card or push tap): auto-open the
  // target assignment once — respond flow while their question waits,
  // both-answers view once it is complete.
  const handledParamsRef = useRef(false);
  useEffect(() => {
    if (handledParamsRef.current) return;
    if (!paramAssignmentId && !paramPromptId) return;
    if (!assignments || !user?.id) return;
    const target = assignments.find(
      (a) =>
        (paramAssignmentId ? a.id === paramAssignmentId : a.promptId === paramPromptId) &&
        isLiveExploreAssignment(a)
    );
    if (!target) return;
    handledParamsRef.current = true;
    if (target.category) setSelectedCategory(target.category);
    const partnerAsked =
      target.status === 'partial' &&
      target.firstResponderId != null &&
      target.firstResponderId !== user.id;
    if (partnerAsked) {
      const listed = prompts?.find((prompt) => prompt.id === target.promptId);
      setActivePrompt(
        listed ?? {
          id: target.promptId,
          text: target.promptText,
          hint: target.promptHint,
          type: target.category,
          emotionalDepth: '',
          responseFormat: target.responseFormat,
          scaleConfig: target.scaleConfig,
        }
      );
      setActiveAssignmentId(target.id);
      setMode('responding');
    } else if (target.status === 'completed') {
      setRevealAssignmentId(target.id);
    }
  }, [paramAssignmentId, paramPromptId, assignments, user?.id, prompts]);

  async function handleStartPrompt(prompt: ExplorePrompt) {
    // No couple linked — keep the user on the screen with a quiet inline
    // notice on this card instead of throwing a raw alert at them.
    if (!user?.coupleId) {
      setLinkNoticePromptId(prompt.id);
      return;
    }
    // Premium gate: initiating a send is premium; answering a question the
    // partner already sent (they responded first) is always free.
    const existing = getAssignmentForPrompt(prompt.id);
    const partnerAskedThis =
      existing?.status === 'partial' &&
      existing.firstResponderId != null &&
      existing.firstResponderId !== user.id;
    const sendLocked = premiumGates({
      gatesEnabled: FEATURES.premiumGates,
      isPremium,
      isPremiumLoading: premiumLoading,
      exploreSendsThisMonth: freeUsage?.exploreSendsThisMonth,
      usageUnavailable: freeUsageError,
    }).exploreSendLocked;
    if (!partnerAskedThis && sendLocked) {
      logEvent('gate_hit', { surface: 'explore_send' });
      setShowPaywall(true);
      return;
    }
    hapticImpact();
    try {
      const result = await startExplore.mutateAsync(prompt);
      setLinkNoticePromptId(null);
      setActivePrompt(prompt);
      setActiveAssignmentId(result.assignmentId);
      setScaleValue(null);
      setMode('responding');
    } catch (error: unknown) {
      if (error instanceof NoCoupleLinkedError) {
        setLinkNoticePromptId(prompt.id);
        return;
      }
      Alert.alert(t('explore.startErrorTitle'), t('explore.startErrorBody'));
    }
  }

  async function handleSubmit() {
    if (!activeAssignmentId || !activePrompt) return;
    const isScale = activePrompt.responseFormat === 'scale';
    if (isScale ? scaleValue == null : responseText.length < 10) return;
    hapticNotification(NotificationFeedbackType.Success);
    Keyboard.dismiss();
    try {
      const result = await submitResponse.mutateAsync({
        assignmentId: activeAssignmentId,
        responseText: isScale ? responseText.trim() : responseText,
        ...(isScale && scaleValue != null ? { responseScore: scaleValue } : {}),
      });
      setMode('browse');
      setActivePrompt(null);
      setActiveAssignmentId(null);
      setResponseText('');
      setScaleValue(null);
      if (result.safetyMatch) setShowSafetyResources(true);
    } catch {
      Alert.alert(t('explore.saveErrorTitle'), t('explore.saveErrorBody'));
    }
  }

  // ─── Responding mode ───
  if (mode === 'responding' && activePrompt) {
    return (
      <SafeAreaView style={styles.container}>
        <Stack.Screen options={{ headerShown: false }} />
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.flex}
        >
          <ScrollView
            style={styles.scrollView}
            contentContainerStyle={styles.respondingScroll}
            keyboardShouldPersistTaps="handled"
          >
            {/* The question renders on the same ink hero surface as the
                daily prompt card \u2014 one design language for every prompt. */}
            <Animated.View entering={FadeIn.duration(300)} style={styles.heroCard}>
              <ToneShapes variant="black" />

              {(() => {
                const promptCategory = getCategoryByType(activePrompt.type);
                return promptCategory ? (
                  <View style={styles.heroEyebrowRow}>
                    <Icon
                      name={promptCategory.icon}
                      size="sm"
                      color={colors.onDark.muted}
                      weight="regular"
                    />
                    <Text style={styles.heroEyebrow}>{promptCategory.label}</Text>
                  </View>
                ) : null;
              })()}

              <Text style={styles.heroPrompt}>{personalize(activePrompt.text)}</Text>
              {activePrompt.hint && (
                <Text style={styles.heroHint}>{personalize(activePrompt.hint)}</Text>
              )}

              {activePrompt.responseFormat === 'scale' ? (
                <Animated.View entering={FadeInUp.duration(400).delay(80)} style={styles.heroScale}>
                  <ScaleSlider
                    value={scaleValue}
                    onChange={setScaleValue}
                    minLabel={(activePrompt.scaleConfig ?? DEFAULT_SCALE_CONFIG).minLabel}
                    maxLabel={(activePrompt.scaleConfig ?? DEFAULT_SCALE_CONFIG).maxLabel}
                    min={(activePrompt.scaleConfig ?? DEFAULT_SCALE_CONFIG).min}
                    max={(activePrompt.scaleConfig ?? DEFAULT_SCALE_CONFIG).max}
                    tone="dark"
                  />
                </Animated.View>
              ) : null}

              <Animated.View entering={FadeInUp.duration(400).delay(100)}>
                <TextInput
                  style={styles.heroInput}
                  placeholder={
                    activePrompt.responseFormat === 'scale'
                      ? t('today.scaleNotePlaceholder')
                      : t('explore.placeholder')
                  }
                  placeholderTextColor={colors.onDark.muted}
                  multiline
                  textAlignVertical="top"
                  value={responseText}
                  onChangeText={setResponseText}
                  autoFocus={activePrompt.responseFormat !== 'scale'}
                />
              </Animated.View>
            </Animated.View>

            <View style={styles.respondingFooter}>
              <Text style={styles.charHint}>
                {activePrompt.responseFormat === 'scale'
                  ? scaleValue != null
                    ? t('explore.readyToShare')
                    : t('today.chooseNumber')
                  : responseText.length < 10
                    ? t('explore.moreCharacters', { count: 10 - responseText.length })
                    : t('explore.readyToShare')}
              </Text>

              <View style={styles.buttonRow}>
                <TouchableOpacity
                  style={styles.cancelButton}
                  onPress={() => {
                    setMode('browse');
                    setResponseText('');
                    setScaleValue(null);
                  }}
                >
                  <Text style={styles.cancelText} maxFontSizeMultiplier={1.4}>{t('explore.back')}</Text>
                </TouchableOpacity>
                <Animated.View style={[{ flex: 1 }, submitAnimStyle]}>
                  <TouchableOpacity
                    style={[
                      styles.submitButton,
                      ((activePrompt.responseFormat === 'scale'
                        ? scaleValue == null
                        : responseText.length < 10) ||
                        submitResponse.isPending) &&
                        styles.disabled,
                    ]}
                    onPress={handleSubmit}
                    onPressIn={() => {
                      submitScale.value = withTiming(0.96, { duration: 100 });
                    }}
                    onPressOut={() => {
                      submitScale.value = withSpring(1, {
                        damping: 12,
                        stiffness: 200,
                      });
                    }}
                    disabled={
                      (activePrompt.responseFormat === 'scale'
                        ? scaleValue == null
                        : responseText.length < 10) || submitResponse.isPending
                    }
                    activeOpacity={0.8}
                  >
                    <Text style={styles.submitText} maxFontSizeMultiplier={1.4}>
                      {submitResponse.isPending ? t('explore.sending') : t('explore.share')}
                    </Text>
                    {!submitResponse.isPending && (
                      <Icon name="arrow-right" size="sm" color={colors.text.inverse} />
                    )}
                  </TouchableOpacity>
                </Animated.View>
              </View>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
        <SafetyResources
          visible={showSafetyResources}
          onClose={() => setShowSafetyResources(false)}
        />
      </SafeAreaView>
    );
  }

  // ─── Browse mode ───
  return (
    <SafeAreaView style={styles.container}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Header — eyebrow + Nunito-Black headline. No back button: this is a
          root tab in v1 (canGoBack() is true from the launch redirect). */}
      <View style={styles.header}>
        <Text style={styles.headerEyebrow}>{t('explore.eyebrow')}</Text>
        <Text style={styles.headerTitle}>{t('explore.title')}</Text>
      </View>

      {/* Collection chips */}
      <View style={styles.categoryScrollContainer}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.categoryRow}
        >
        {EXPLORE_COLLECTIONS.map((coll) => {
          const isActive = !selectedCategory && coll.id === selectedCollection;
          return (
            <Pressable
              key={coll.id}
              style={[
                styles.categoryChip,
                isActive ? styles.categoryChipActive : styles.categoryChipInactive,
              ]}
              onPress={() => {
                setSelectedCollection(coll.id);
                setSelectedCategory(null);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: isActive }}
              accessibilityLabel={coll.label}
            >
              <Icon
                name={coll.icon}
                size={18}
                color={isActive ? colors.text.inverse : colors.accent.primary}
              />
              <Text
                style={[
                  styles.categoryChipLabel,
                  isActive
                    ? styles.categoryChipLabelActive
                    : styles.categoryChipLabelInactive,
                ]}
              >
                {coll.label}
              </Text>
            </Pressable>
          );
        })}
        </ScrollView>
      </View>

      {/* Collection/category hero */}
      {(currentCategory || currentCollection) && (
        <Animated.View
          key={heroLabel}
          entering={FadeIn.duration(300)}
          style={styles.categoryHero}
        >
          <ToneShapes variant="black" />
          <View style={styles.heroEyebrowRow}>
            <Icon
              name={heroIcon}
              size="sm"
              color={colors.onDark.muted}
              weight="regular"
            />
            <Text style={styles.heroEyebrow}>{heroLabel}</Text>
          </View>
          <Text style={styles.categoryHeroText}>{heroDescription}</Text>
        </Animated.View>
      )}

      {/* Prompt list */}
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.promptList}
      >
        {isLoading ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="small" color={colors.accent.primary} />
          </View>
        ) : promptsFailed ? (
          // Quiet in-shell error — header and chips stay put above
          <QueryError
            message={t('explore.loadError')}
            onRetry={() => refetchPrompts()}
          />
        ) : !prompts || prompts.length === 0 ? (
          <Animated.View entering={FadeIn.duration(400)} style={styles.emptyState}>
            <Text style={styles.emptyText}>{t('explore.emptyCategory')}</Text>
          </Animated.View>
        ) : (
          prompts.map((prompt, index) => {
            const existing = getAssignmentForPrompt(prompt.id);
            const status = existing?.status;
            // Who is this partial waiting on? first_responder_id is the asker.
            const iAskedThis =
              status === 'partial' && !!existing?.firstResponderId &&
              existing.firstResponderId === user?.id;
            const partnerAskedThis =
              status === 'partial' && !!existing?.firstResponderId &&
              existing.firstResponderId !== user?.id;
            // Sealed-waiting inline re-read (my own answer only, partials).
            // Completed cards stay compact — they open the reveal sheet.
            const isViewing = !!existing && viewingAssignmentId === existing.id;
            const toggleViewing = () =>
              setViewingAssignmentId(isViewing ? null : existing?.id ?? null);

            return (
              <Animated.View
                key={prompt.id}
                entering={FadeInUp.duration(400).delay(index * 80)}
              >
                <View style={styles.promptCard}>
                  {/* No accent bar on list cards — a cue on every card is a
                      cue on none. Only a primary/hero surface carries it. */}
                  <View style={styles.promptContent}>
                    <Text style={styles.promptText}>{personalize(prompt.text)}</Text>
                    {prompt.hint && (
                      <Text style={styles.promptHint}>{personalize(prompt.hint)}</Text>
                    )}
                    {/* No depth badge — "Surface/Medium/Deep" is internal
                        taxonomy, not user vocabulary. The action stands alone. */}
                    <View style={styles.promptFooter}>
                      {status === 'completed' ? (
                        <TouchableOpacity
                          style={styles.statusBadge}
                          onPress={() => setRevealAssignmentId(existing?.id ?? null)}
                          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                          accessibilityRole="button"
                        >
                          <Icon name="checks" size={14} color={colors.semantic.success} />
                          <Text style={[styles.statusText, { color: colors.semantic.success }]}>
                            {t('explore.seeBothAnswers')}
                          </Text>
                        </TouchableOpacity>
                      ) : iAskedThis ? (
                        // Sealed-waiting: tap re-reads YOUR OWN answer only —
                        // the partner's stays sealed until you both answered.
                        <TouchableOpacity
                          style={styles.statusBadge}
                          onPress={toggleViewing}
                          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                          accessibilityRole="button"
                        >
                          <Icon name="hourglass" size={14} color={colors.text.secondary} />
                          <Text style={[styles.statusText, { color: colors.text.secondary }]}>
                            {t('explore.waitingOn', { name: partnerName })}
                          </Text>
                        </TouchableOpacity>
                      ) : partnerAskedThis ? (
                        <View style={styles.askedRow}>
                          <Text style={styles.askedText}>
                            {t('explore.askedYouThis', { name: partnerName })}
                          </Text>
                          <TouchableOpacity
                            style={styles.respondButton}
                            onPress={() => handleStartPrompt(prompt)}
                            disabled={startExplore.isPending}
                            accessibilityRole="button"
                          >
                            <Text style={styles.respondButtonText} maxFontSizeMultiplier={1.4}>
                              {t('explore.respond')}
                            </Text>
                          </TouchableOpacity>
                        </View>
                      ) : (
                        <TouchableOpacity
                          style={styles.respondButton}
                          onPress={() => handleStartPrompt(prompt)}
                          disabled={startExplore.isPending}
                          accessibilityRole="button"
                        >
                          <Text style={styles.respondButtonText} maxFontSizeMultiplier={1.4}>
                            {t('explore.respond')}
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>
                    {iAskedThis && (
                      <Text style={styles.sealedLine}>{t('explore.sealedLine')}</Text>
                    )}
                    {/* Quiet notice on the respond action — no couple linked */}
                    {linkNoticePromptId === prompt.id && (
                      <Animated.View entering={FadeIn.duration(300)} style={styles.linkNotice}>
                        <Icon name="users" size={14} color={colors.text.secondary} />
                        <Text style={styles.linkNoticeText}>{t('explore.linkFirst')}</Text>
                      </Animated.View>
                    )}
                    {/* Sealed-waiting re-read — while partial only YOUR
                        answer is exposed (the hook enforces the seal).
                        Completed answers open in the reveal sheet instead. */}
                    {isViewing &&
                      iAskedThis &&
                      (responsesLoading ? (
                        <View style={styles.responsesSection} testID="explore-responses-loading">
                          <View style={styles.responseCard}>
                            <Skeleton width={48} height={12} />
                            <Skeleton height={16} />
                            <Skeleton height={16} width="70%" />
                          </View>
                          <View style={styles.responseCard}>
                            <Skeleton width={64} height={12} />
                            <Skeleton height={16} width="85%" />
                          </View>
                        </View>
                      ) : responsesFailed ? (
                        <View style={styles.responsesSection}>
                          <Text style={styles.responsesErrorText} accessibilityLiveRegion="polite">
                            {t('explore.answersLoadFailed')}
                          </Text>
                          <TouchableOpacity
                            onPress={() => refetchResponses()}
                            accessibilityRole="button"
                            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                          >
                            <Text style={styles.responsesRetryText} accessibilityLiveRegion="polite">{t('common.tryAgain')}</Text>
                          </TouchableOpacity>
                        </View>
                      ) : viewingResponses ? (
                        <Animated.View entering={FadeIn.duration(300)} style={styles.responsesSection}>
                          {viewingResponses.map((r) => (
                            <View key={r.id} style={styles.responseCard}>
                              <Text style={styles.responseAuthor}>
                                {r.isCurrentUser ? t('common.you') : partnerName}
                              </Text>
                              {typeof r.score === 'number' && (
                                <Text style={styles.responseScore}>
                                  {t('explore.scoreOfTen', { score: r.score })}
                                </Text>
                              )}
                              {typeof r.text === 'string' && r.text.trim().length > 0 && (
                                <Text style={styles.responseText}>{r.text}</Text>
                              )}
                            </View>
                          ))}
                        </Animated.View>
                      ) : null)}
                  </View>
                </View>
              </Animated.View>
            );
          })
        )}

        {/* Revisit section — questions the couple already answered */}
        {completedAssignments.length > 0 && (
          <View style={styles.revisitSection}>
            <ExploreRevisit
              assignments={completedAssignments}
              onPress={(a) => {
                // Revisit lists COMPLETED assignments, and a completed
                // answer is read in the reveal sheet. Setting
                // viewingAssignmentId here (as it did until 2026-11-14) was
                // a dead tap: the only consumer of that state also requires
                // status === 'partial', which Revisit never lists.
                setRevealAssignmentId(a.id);
                logEvent('explore_revisit_opened', { assignment_id: a.id });
              }}
            />
          </View>
        )}
      </ScrollView>

      {/* ─── Reveal sheet: a completed explore question gets the same
          two-beat CompletionMoment ceremony as the daily reveal. Full
          choreography plays on the first open per assignment (reveal_seen
          key inside CompletionMoment); revisits settle flat. ─── */}
      <Modal
        visible={revealAssignment != null}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setRevealAssignmentId(null)}
      >
        <View style={styles.revealSheet}>
          <View style={styles.revealHeader}>
            <TouchableOpacity
              onPress={() => setRevealAssignmentId(null)}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              accessibilityRole="button"
              testID="explore-reveal-close"
            >
              <Text style={styles.revealDone} maxFontSizeMultiplier={1.4}>
                {t('common.done')}
              </Text>
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={styles.revealScroll}>
            {revealAssignment &&
              (revealLoading ? (
                <View style={styles.revealLoading} testID="explore-reveal-loading">
                  <Skeleton width={120} height={12} />
                  <Skeleton height={18} />
                  <Skeleton height={18} width="80%" />
                  <Skeleton height={64} borderRadius={12} />
                  <Skeleton height={64} borderRadius={12} />
                </View>
              ) : revealFailed ? (
                <View style={styles.revealLoading}>
                  <Text style={styles.responsesErrorText} accessibilityLiveRegion="polite">
                    {t('explore.answersLoadFailed')}
                  </Text>
                  <TouchableOpacity
                    onPress={() => refetchReveal()}
                    accessibilityRole="button"
                    hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                  >
                    <Text style={styles.responsesRetryText} accessibilityLiveRegion="polite">{t('common.tryAgain')}</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <CompletionMoment
                  key={revealAssignment.id}
                  assignmentId={revealAssignment.id}
                  promptText={personalize(revealAssignment.promptText)}
                  yourResponse={myRevealResponse?.text ?? ''}
                  partnerResponse={partnerRevealResponse?.text ?? ''}
                  yourScore={
                    typeof myRevealResponse?.score === 'number' ? myRevealResponse.score : null
                  }
                  partnerScore={
                    typeof partnerRevealResponse?.score === 'number'
                      ? partnerRevealResponse.score
                      : null
                  }
                  partnerName={partnerName}
                  myReaction={myReaction}
                  partnerReaction={partnerReaction}
                  onReact={(r) =>
                    reaction.mutate({
                      assignmentId: revealAssignment.id,
                      reaction: r,
                      promptType: revealAssignment.category,
                    })
                  }
                />
              ))}
          </ScrollView>
        </View>
      </Modal>

      <SafetyResources
        visible={showSafetyResources}
        onClose={() => setShowSafetyResources(false)}
      />
      <Paywall
        visible={showPaywall}
        onClose={() => setShowPaywall(false)}
        source="explore_send"
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface.background },
  flex: { flex: 1 },
  scrollView: { flex: 1 },

  // Header — eyebrow + Nunito-Black headline
  header: {
    paddingHorizontal: spacing.screen,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  backButton: {
    padding: spacing.sm,
    marginLeft: -spacing.sm,
    marginBottom: spacing.xs,
    alignSelf: 'flex-start',
  },
  headerEyebrow: {
    ...typography.eyebrow,
    color: colors.text.secondary,
    marginBottom: spacing.sm,
  },
  headerTitle: {
    ...typography.display,
    color: colors.text.primary,
  },

  // Category tabs
  categoryScrollContainer: { flexShrink: 0 },
  categoryRow: { paddingHorizontal: spacing.screen, gap: spacing.itemGap, paddingBottom: spacing.smd },
  // Chips — identity is carried by the icon, not a per-category hue.
  // Unselected: warm tint + coral. Selected: coral + white.
  categoryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    gap: spacing.sm,
  },
  categoryChipActive: {
    backgroundColor: colors.accent.primary,
  },
  categoryChipInactive: {
    backgroundColor: colors.surface.warmTint,
  },
  categoryChipLabel: {
    ...typography.caption,
  },
  categoryChipLabelActive: {
    color: colors.text.inverse,
  },
  categoryChipLabelInactive: {
    color: colors.accent.primaryText,
  },

  // Selected category — ink mini-hero (the prompt-card design language)
  categoryHero: {
    backgroundColor: colors.surface.ink,
    borderRadius: radius.hero,
    padding: spacing.cardPad,
    marginHorizontal: spacing.screen,
    marginBottom: spacing.smd,
    overflow: 'hidden',
    ...shadow.card,
  },
  categoryHeroText: {
    ...typography.heading,
    color: colors.text.inverse,
  },
  heroEyebrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.smd,
  },
  heroEyebrow: {
    ...typography.eyebrow,
    color: colors.onDark.muted,
  },

  // Prompt list
  promptList: { paddingHorizontal: spacing.screen, paddingBottom: spacing.xl, gap: spacing.smd },
  revisitSection: {
    paddingHorizontal: spacing.screen,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border.default,
    marginTop: spacing.md,
  },
  loadingContainer: { paddingTop: spacing.xl, alignItems: 'center' },
  emptyState: { paddingTop: spacing.xl, alignItems: 'center' },
  emptyText: {
    ...typography.bodySm,
    color: colors.text.secondary,
  },

  // Prompt card
  promptCard: {
    backgroundColor: colors.surface.card,
    borderRadius: radius.hero,
    ...shadow.card,
    overflow: 'hidden',
  },
  promptContent: { padding: spacing.cardPad },
  // Questions read in the prompt voice — the same Nunito-Black scale as the
  // daily card, one step down for list density.
  promptText: {
    ...typography.heading,
    color: colors.text.primary,
    marginBottom: spacing.sm,
  },
  promptHint: {
    ...typography.caption,
    color: colors.text.secondary,
    fontStyle: 'italic',
    marginBottom: spacing.smd,
  },
  promptFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    marginTop: spacing.xs,
  },

  // Quiet inline notice — respond needs a linked partner
  linkNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.smd,
  },
  linkNoticeText: {
    ...typography.caption,
    color: colors.text.secondary,
    flex: 1,
  },

  // Status badges
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    minHeight: 44,
  },
  statusText: {
    ...typography.caption,
  },

  // Sealed-waiting quiet line (below the footer, my-answer prompts only)
  sealedLine: {
    ...typography.caption,
    color: colors.text.secondary,
    marginTop: spacing.sm,
  },

  // Answers failed to load — quiet inline notice + retry
  responsesErrorText: {
    ...typography.caption,
    color: colors.text.secondary,
  },
  responsesRetryText: {
    ...typography.bodySm,
    color: colors.accent.primaryText,
    marginTop: spacing.xs,
  },

  // "{name} asked you this" + Respond
  askedRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.smd,
  },
  askedText: {
    ...typography.caption,
    color: colors.accent.primaryText,
    flexShrink: 1,
  },

  // Respond button — coral pill, uppercase letterspaced label
  respondButton: {
    backgroundColor: colors.accent.primaryButton,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    justifyContent: 'center',
  },
  respondButtonText: {
    ...typography.btn,
    color: colors.text.inverse,
  },

  // Response viewer — two labeled answer cards (You / partner name)
  responsesSection: {
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border.default,
    gap: spacing.smd,
  },
  responseCard: {
    backgroundColor: colors.surface.background,
    borderRadius: radius.card,
    padding: spacing.md,
    gap: spacing.xs,
  },
  responseAuthor: {
    ...typography.eyebrow,
    color: colors.text.secondary,
  },
  responseScore: {
    ...typography.body,
    color: colors.text.primary,
  },
  responseText: {
    ...typography.body,
    color: colors.text.primary,
  },

  // Reveal sheet (completed assignments — CompletionMoment ceremony)
  revealSheet: {
    flex: 1,
    backgroundColor: colors.surface.background,
  },
  revealHeader: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: spacing.screen,
    paddingTop: spacing.md,
  },
  revealDone: {
    ...typography.body,
    color: colors.accent.primaryText,
  },
  revealScroll: {
    padding: spacing.screen,
    paddingBottom: spacing.xl,
  },
  revealLoading: {
    backgroundColor: colors.surface.card,
    borderRadius: radius.hero,
    padding: spacing.lg,
    gap: spacing.smd,
    ...shadow.card,
  },

  // Responding mode
  respondingScroll: { padding: spacing.screen, flexGrow: 1 },
  // Responding — the ink hero card (same surface as the daily prompt card)
  heroCard: {
    backgroundColor: colors.surface.ink,
    borderRadius: radius.hero,
    padding: spacing.cardPad,
    paddingTop: spacing.lg,
    overflow: 'hidden',
    marginBottom: spacing.md,
    ...shadow.card,
  },
  heroPrompt: {
    ...typography.headingLg,
    color: colors.text.inverse,
  },
  heroHint: {
    ...typography.bodySm,
    color: colors.onDark.muted,
    fontStyle: 'italic',
    marginTop: spacing.sm,
  },
  heroScale: {
    marginTop: spacing.md,
  },
  heroInput: {
    marginTop: spacing.md,
    backgroundColor: colors.onDark.field,
    borderRadius: radius.input,
    padding: spacing.md,
    ...typography.body,
    color: colors.text.inverse,
    minHeight: 160,
    textAlignVertical: 'top',
  },
  respondingFooter: { marginTop: spacing.md },
  charHint: {
    ...typography.caption,
    color: colors.text.secondary,
    marginBottom: spacing.smd,
  },
  buttonRow: { flexDirection: 'row', gap: spacing.smd, alignItems: 'center' },
  cancelButton: { paddingVertical: spacing.md, paddingHorizontal: spacing.md },
  cancelText: {
    ...typography.body,
    color: colors.text.secondary,
  },
  submitButton: {
    backgroundColor: colors.accent.primary,
    borderRadius: radius.pill,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  submitText: {
    ...typography.btn,
    color: colors.text.inverse,
  },
  disabled: { opacity: 0.4 },
});
