import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

/** A small URL-backed state value for worklist filters that need durable deep links. */
export function useSearchParamState(
  key: string,
  defaultValue = "",
): readonly [string, (value: string) => void] {
  const [params, setParams] = useSearchParams();
  const value = params.get(key) ?? defaultValue;

  const setValue = useCallback(
    (nextValue: string): void => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (nextValue === defaultValue) next.delete(key);
          else next.set(key, nextValue);
          return next;
        },
        { replace: true },
      );
    },
    [defaultValue, key, setParams],
  );

  return [value, setValue];
}
