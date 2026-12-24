import { useState, useEffect, useCallback, createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithCredential,
  getAdditionalUserInfo,
  OAuthProvider,
  GoogleAuthProvider,
  signOut as firebaseSignOut,
  sendPasswordResetEmail,
  sendEmailVerification,
  User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { GoogleSignin } from '@react-native-google-signin/google-signin';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';
import { auth, db } from '@/config/firebase';
import { unregisterPushToken } from '@/services/notifications';
import { resolveStoredMedia } from '@/services/storageUri';
import { pickStoredMedia } from '@/utils/storageUri';
import { logger } from '@/utils/logger';
import { User, ToneCalibration, RelationshipStage } from '@/types';

interface AuthState {
  user: User | null;
  firebaseUser: FirebaseUser | null;
  isLoading: boolean;
  isAuthenticated: boolean;
}

interface SocialAuthResult {
  isNewUser: boolean;
}

interface AuthActions {
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  signInWithGoogle: () => Promise<SocialAuthResult>;
  signInWithApple: () => Promise<SocialAuthResult>;
  signOut: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<(AuthState & AuthActions) | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const value = useAuthInternal();
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState & AuthActions {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

function useAuthInternal(): AuthState & AuthActions {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Fetch user document from Firestore, auto-creating if missing
  const fetchUserDoc = useCallback(async (fbUser: FirebaseUser): Promise<User | null> => {
    try {
      const userRef = doc(db, 'users', fbUser.uid);
      let userSnap = await getDoc(userRef);

      // Safety net: if Auth account exists but Firestore doc is missing, create it
      if (!userSnap.exists()) {
        logger.warn('User doc missing for authenticated user, creating:', fbUser.uid);
        await setDoc(userRef, {
          email: (fbUser.email || '').toLowerCase(),
          display_name: null,
          partner_name: null,
          couple_id: null,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          tone_calibration: 'solid',
          push_tokens: [],
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
          last_active_at: serverTimestamp(),
          onboarding_completed_at: null,
          is_onboarded: false,
          is_deleted: false,
          photo_url: null,
          partner_photo_url: null,
          love_language: null,
          relationship_stage: null,
          pending_check_in: false,
        });
        userSnap = await getDoc(userRef);
      }

      if (userSnap.exists()) {
        const data = userSnap.data();

        // Timezone self-heal: the server schedules deliveries/reminders and
        // computes "today" from users.timezone, so a stale value (captured on
        // an old device or never set) shifts the whole daily rhythm. When the
        // device disagrees with the stored value, the device wins.
        const deviceTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (deviceTimezone && data.timezone !== deviceTimezone) {
          updateDoc(userRef, {
            timezone: deviceTimezone,
            updated_at: serverTimestamp(),
          }).catch((error: unknown) => {
            logger.warn('Timezone self-heal failed:', error);
          });
        }

        return {
          id: fbUser.uid,
          email: data.email,
          displayName: data.display_name,
          partnerName: data.partner_name,
          coupleId: data.couple_id,
          timezone: deviceTimezone || data.timezone,
          toneCalibration: data.tone_calibration || 'solid',
          isOnboarded: data.is_onboarded || false,
          photoUrl: await resolveStoredMedia(pickStoredMedia(data.photo_path, data.photo_url)),
          partnerPhotoUrl: await resolveStoredMedia(
            pickStoredMedia(data.partner_photo_path, data.partner_photo_url)
          ),
          loveLanguage: data.love_language || null,
          locale: data.locale || null,
          relationshipStage: data.relationship_stage || null,
          pendingCheckIn: data.pending_check_in || false,
          remindToRespond: data.remind_to_respond !== false,
          notifyPartnerResponse: data.notify_partner_response !== false,
        };
      }
      return null;
    } catch (error) {
      logger.error('Error fetching user doc:', error);
      return null;
    }
  }, []);

  // Listen to auth state changes
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);

      if (fbUser) {
        const userData = await fetchUserDoc(fbUser);
        setUser(userData);
      } else {
        setUser(null);
      }

      setIsLoading(false);
    });

    return unsubscribe;
  }, [fetchUserDoc]);

  // Sign in with email/password
  const signIn = useCallback(async (email: string, password: string) => {
    setIsLoading(true);
    try {
      const { user: fbUser } = await signInWithEmailAndPassword(auth, email, password);
      // Explicitly fetch and set user doc (matching signUp behavior)
      // so state is ready before callers navigate away
      const userData = await fetchUserDoc(fbUser);
      setUser(userData);
    } finally {
      setIsLoading(false);
    }
  }, [fetchUserDoc]);

  // Sign up with email/password
  const signUp = useCallback(async (email: string, password: string) => {
    setIsLoading(true);
    try {
      const { user: newUser } = await createUserWithEmailAndPassword(auth, email, password);

      // Send verification email (non-blocking)
      sendEmailVerification(newUser).catch((err) =>
        logger.warn('Could not send verification email:', err)
      );

      // Create user document in Firestore
      const userRef = doc(db, 'users', newUser.uid);
      await setDoc(userRef, {
        email: email.toLowerCase(),
        display_name: null,
        partner_name: null,
        couple_id: null,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        tone_calibration: 'solid',
        push_tokens: [],
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
        last_active_at: serverTimestamp(),
        onboarding_completed_at: null,
        is_onboarded: false,
        is_deleted: false,
        photo_url: null,
        partner_photo_url: null,
        love_language: null,
        relationship_stage: null,
        pending_check_in: false,
      });

      // Fetch user doc now that it exists — onAuthStateChanged may have
      // already fired before setDoc completed, leaving user as null
      const userData = await fetchUserDoc(newUser);
      setUser(userData);
    } finally {
      setIsLoading(false);
    }
  }, [fetchUserDoc]);

  // Create Firestore user doc for social auth users
  const createSocialUserDoc = useCallback(async (
    fbUser: FirebaseUser,
    authProvider: 'google' | 'apple',
    displayName?: string | null,
    photoUrl?: string | null,
  ) => {
    const userRef = doc(db, 'users', fbUser.uid);
    await setDoc(userRef, {
      email: (fbUser.email || '').toLowerCase(),
      display_name: displayName || null,
      partner_name: null,
      couple_id: null,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      tone_calibration: 'solid',
      push_tokens: [],
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
      last_active_at: serverTimestamp(),
      onboarding_completed_at: null,
      is_onboarded: false,
      is_deleted: false,
      photo_url: photoUrl || null,
      partner_photo_url: null,
      love_language: null,
      relationship_stage: null,
      pending_check_in: false,
      auth_provider: authProvider,
    });
  }, []);

  // Sign in with Google
  const signInWithGoogleFn = useCallback(async (): Promise<SocialAuthResult> => {
    setIsLoading(true);
    try {
      await GoogleSignin.hasPlayServices();
      const response = await GoogleSignin.signIn();
      const idToken = response.data?.idToken;
      if (!idToken) throw new Error('Google sign-in failed: no ID token');

      const credential = GoogleAuthProvider.credential(idToken);
      const result = await signInWithCredential(auth, credential);
      const isNewUser = getAdditionalUserInfo(result)?.isNewUser ?? false;

      if (isNewUser) {
        await createSocialUserDoc(
          result.user,
          'google',
          result.user.displayName,
          result.user.photoURL,
        );
      }

      const userData = await fetchUserDoc(result.user);
      setUser(userData);
      return { isNewUser };
    } finally {
      setIsLoading(false);
    }
  }, [fetchUserDoc, createSocialUserDoc]);

  // Sign in with Apple
  const signInWithAppleFn = useCallback(async (): Promise<SocialAuthResult> => {
    setIsLoading(true);
    try {
      // Generate nonce for security
      const rawNonce = Math.random().toString(36).substring(2, 34);
      const hashedNonce = await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        rawNonce,
      );

      const appleCredential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
        nonce: hashedNonce,
      });

      if (!appleCredential.identityToken) {
        throw new Error('Apple sign-in failed: no identity token');
      }

      const provider = new OAuthProvider('apple.com');
      const credential = provider.credential({
        idToken: appleCredential.identityToken,
        rawNonce,
      });
      const result = await signInWithCredential(auth, credential);
      const isNewUser = getAdditionalUserInfo(result)?.isNewUser ?? false;

      if (isNewUser) {
        // Apple only shares name on first auth — capture it now
        const fullName = appleCredential.fullName;
        const displayName = fullName
          ? [fullName.givenName, fullName.familyName].filter(Boolean).join(' ') || null
          : null;

        await createSocialUserDoc(
          result.user,
          'apple',
          displayName,
          null,
        );
      }

      const userData = await fetchUserDoc(result.user);
      setUser(userData);
      return { isNewUser };
    } finally {
      setIsLoading(false);
    }
  }, [fetchUserDoc, createSocialUserDoc]);

  // Sign out
  const signOut = useCallback(async () => {
    setIsLoading(true);
    try {
      // Hand this device's push token back BEFORE signing out — the rules
      // only allow a user to write their own doc while still signed in.
      // A push token addresses a device, not an account, so leaving it
      // behind means the next account signed in here does not replace the
      // last one: the phone keeps receiving pushes for every account it has
      // ever held. That is how the founder ended up with three identical
      // daily prompts each morning (2026-08-23). Never throws.
      const signingOutUserId = auth.currentUser?.uid;
      if (signingOutUserId) {
        await unregisterPushToken(signingOutUserId);
      }
      await firebaseSignOut(auth);
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Reset password
  const resetPassword = useCallback(async (email: string) => {
    await sendPasswordResetEmail(auth, email);
  }, []);

  // Refresh user data
  const refreshUser = useCallback(async () => {
    if (firebaseUser) {
      const userData = await fetchUserDoc(firebaseUser);
      setUser(userData);
    }
  }, [firebaseUser, fetchUserDoc]);

  return {
    user,
    firebaseUser,
    isLoading,
    isAuthenticated: !!firebaseUser,
    signIn,
    signUp,
    signInWithGoogle: signInWithGoogleFn,
    signInWithApple: signInWithAppleFn,
    signOut,
    resetPassword,
    refreshUser,
  };
}
