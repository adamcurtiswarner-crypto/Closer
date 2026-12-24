import { ref, getDownloadURL } from 'firebase/storage';
import { storage } from '@/config/firebase';
import { isHttpUrl, isStoragePath } from '@/utils/storageUri';
import { logger } from '@/utils/logger';

const resolvedCache = new Map<string, string>();

/**
 * Turn a stored media value into a URI that React Native Image can load.
 * Legacy https download URLs are returned unchanged. Storage paths are
 * resolved through the Firebase Storage SDK (auth + rules checked) and
 * cached in memory for the session.
 */
export async function resolveStoredMedia(value: string | null | undefined): Promise<string | null> {
  if (!value) return null;
  if (isHttpUrl(value)) return value;
  if (!isStoragePath(value)) return value;

  const cached = resolvedCache.get(value);
  if (cached) return cached;

  try {
    const url = await getDownloadURL(ref(storage, value));
    resolvedCache.set(value, url);
    return url;
  } catch (error) {
    logger.warn(`Could not resolve Storage path ${value}:`, error);
    return null;
  }
}

export function clearResolvedMediaCache(): void {
  resolvedCache.clear();
}

export async function resolveImageField<T extends { imageUrl: string | null }>(
  item: T
): Promise<T> {
  return { ...item, imageUrl: await resolveStoredMedia(item.imageUrl) };
}
