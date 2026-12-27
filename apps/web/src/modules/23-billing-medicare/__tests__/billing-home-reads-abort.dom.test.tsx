// Billing Home sends about two dozen reads at once. A superseded screen must cancel its own, or they stay queued on the
// browser's six connections per origin ahead of the reads the next screen is waiting for.
import { type ApiClient, ApiClientProvider } from "@chartwarden/ui";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ArDashboard } from "../ar-dashboard";

describe("Billing Home reads", () => {
  it("cancels every read still in flight when the screen goes away", () => {
    const signals: (AbortSignal | undefined)[] = [];
    const get = vi.fn((_path: string, init?: { signal?: AbortSignal }) => {
      signals.push(init?.signal);
      return new Promise<never>(() => {});
    });

    const view = render(
      <ApiClientProvider client={{ GET: get, POST: vi.fn() } as unknown as ApiClient}>
        <MemoryRouter>
          <ArDashboard />
        </MemoryRouter>
      </ApiClientProvider>,
    );
    expect(signals.length).toBeGreaterThan(20);
    view.unmount();

    expect(signals.filter((s) => !s?.aborted)).toEqual([]);
  });
});
