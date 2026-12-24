import { isHttpUrl, isStoragePath, pickStoredMedia } from '@/utils/storageUri';

describe('storageUri helpers', () => {
  it('detects legacy https download URLs', () => {
    expect(
      isHttpUrl(
        'https://firebasestorage.googleapis.com/v0/b/x/o/avatars%2Fa%2Fprofile.jpg?alt=media&token=abc'
      )
    ).toBe(true);
    expect(isHttpUrl('avatars/user-1/profile.jpg')).toBe(false);
  });

  it('accepts known Storage object paths', () => {
    expect(isStoragePath('avatars/user-1/profile.jpg')).toBe(true);
    expect(isStoragePath('responses/couple-1/asg-1/user-1.jpg')).toBe(true);
    expect(isStoragePath('../etc/passwd')).toBe(false);
    expect(isStoragePath('https://example.com/x.jpg')).toBe(false);
  });

  it('prefers an explicit path over a legacy URL', () => {
    expect(pickStoredMedia('avatars/user-1/profile.jpg', 'https://legacy')).toBe(
      'avatars/user-1/profile.jpg'
    );
    expect(pickStoredMedia(null, 'https://legacy')).toBe('https://legacy');
    expect(pickStoredMedia(null, null)).toBeNull();
  });
});
