// Only supported files up to the existing upload limit are passed to this worker.
self.onmessage = async ({ data: file }: MessageEvent<File>) => {
  try {
    const buffer = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
    self.postMessage({ hash });
  } catch {
    self.postMessage({});
  }
};
