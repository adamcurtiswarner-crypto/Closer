export const ref = jest.fn((_storage: unknown, path: string) => ({ path }));
export const getDownloadURL = jest.fn(async (storageRef: { path?: string }) => {
  return `https://firebasestorage.googleapis.com/v0/b/mock/o/${encodeURIComponent(storageRef.path || '')}?alt=media&token=mock`;
});
export const uploadBytesResumable = jest.fn(async () => undefined);
