// Share pending reads across remounts. A preview never replaces the fresh read on mount.
export function createRead<T>(fetch: () => Promise<T>, previewMs = 0) {
  let pending: Promise<T> | null = null;
  let last: T | null = null;
  let expires = 0;

  function read() {
    if (pending) return pending;
    const request = fetch().then((value) => {
      if (pending === request && previewMs > 0) {
        last = value;
        expires = Date.now() + previewMs;
      }
      return value;
    }).finally(() => {
      if (pending === request) pending = null;
    });
    pending = request;
    return request;
  }

  function invalidate() {
    pending = null;
    last = null;
  }

  return { read, invalidate, preview: () => Date.now() < expires ? last : null };
}
