import { randomUUID } from 'crypto';
import * as admin from 'firebase-admin';
import { reportError } from './shared';

/**
 * Storage prefixes owned by a couple. Verified against src/services/imageUpload.ts:
 *   partner-photos/{coupleId}/{userId}.jpg
 *   responses/{coupleId}/{assignmentId}/{userId}.jpg
 *   chat/{coupleId}/{messageId}_{userId}.jpg
 *   photos/{coupleId}/{photoId}.jpg
 *   milestones/{coupleId}/{milestoneId}.jpg
 * Avatars live under avatars/{userId}/ and are rotated separately.
 */
export const COUPLE_STORAGE_PREFIXES = [
  'partner-photos',
  'responses',
  'chat',
  'photos',
  'milestones',
] as const;

/**
 * Best-effort rotation of Firebase download tokens for every object under
 * the given prefixes. Missing files and per-object failures are reported
 * and skipped so unlink/delete never block on Storage.
 */
export async function rotateDownloadTokensForPrefixes(
  prefixes: string[],
  context: { userId?: string; coupleId?: string; functionName: string }
): Promise<void> {
  const bucket = admin.storage().bucket();

  for (const prefix of prefixes) {
    try {
      const [files] = await bucket.getFiles({ prefix });
      for (const file of files) {
        try {
          const [metadata] = await file.getMetadata();
          const existing =
            metadata && typeof metadata === 'object' && 'metadata' in metadata
              ? ((metadata as { metadata?: Record<string, unknown> }).metadata || {})
              : {};
          await file.setMetadata({
            metadata: {
              ...existing,
              firebaseStorageDownloadTokens: randomUUID(),
            },
          });
        } catch (error) {
          await reportError(`${context.functionName}:rotateToken`, error, {
            userId: context.userId,
            coupleId: context.coupleId,
            extra: { path: file.name },
          });
        }
      }
    } catch (error) {
      await reportError(`${context.functionName}:listPrefix`, error, {
        userId: context.userId,
        coupleId: context.coupleId,
        extra: { prefix },
      });
    }
  }
}

export async function rotateCoupleDownloadTokens(
  coupleId: string,
  memberIds: string[],
  functionName: string
): Promise<void> {
  const prefixes = [
    ...COUPLE_STORAGE_PREFIXES.map((root) => `${root}/${coupleId}/`),
    ...memberIds.map((memberId) => `avatars/${memberId}/`),
  ];
  await rotateDownloadTokensForPrefixes(prefixes, { coupleId, functionName });
}
