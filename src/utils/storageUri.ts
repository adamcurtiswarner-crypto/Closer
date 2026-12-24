/**
 * Stored media helpers. New uploads persist a Storage object path.
 * Production documents still hold https download URLs from getDownloadURL.
 * Callers must accept both so existing photos keep rendering.
 */

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

export function isStoragePath(value: string): boolean {
  if (!value || isHttpUrl(value)) return false;
  if (value.includes('..') || value.includes('\\')) return false;
  return /^(avatars|partner-photos|responses|chat|photos|milestones)\//.test(value);
}

/**
 * Prefer an explicit path field, then fall back to the legacy URL/path
 * stored in the original field.
 */
export function pickStoredMedia(
  pathValue: unknown,
  urlValue: unknown
): string | null {
  if (typeof pathValue === 'string' && pathValue.length > 0) return pathValue;
  if (typeof urlValue === 'string' && urlValue.length > 0) return urlValue;
  return null;
}
