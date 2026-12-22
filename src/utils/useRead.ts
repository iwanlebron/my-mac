import { useEffect, useRef, useState } from "react";
import type { createRead } from "./read";

export function useRead<T>(source: ReturnType<typeof createRead<T>>, onError: (error: unknown) => void) {
  const [data, setData] = useState(source.preview);
  const [loading, setLoading] = useState(true);
  const version = useRef(0);

  async function load() {
    const current = ++version.current;
    setLoading(true);
    try {
      const result = await source.read();
      if (version.current === current) setData(result);
    } catch (error) {
      if (version.current === current) onError(error);
    } finally {
      if (version.current === current) setLoading(false);
    }
  }

  useEffect(() => {
    load();
    return () => { version.current++; };
  }, [source]);

  function refresh() {
    // A pre-mutation read must not satisfy a post-mutation refresh.
    source.invalidate();
    return load();
  }

  return { data, loading, refresh, setData };
}
