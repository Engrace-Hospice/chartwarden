import { describe, expect, it, vi } from "vitest";
import { failNoticeAttemptBeforeDispatch } from "./external-notice-filing";

describe("failNoticeAttemptBeforeDispatch", () => {
  const queuedAttempt = {
    id: "notice-submission-1",
    outcome: "queued" as const,
    dispatchState: "pending" as const,
  };

  it("settles a pre-HTTP render refusal as a known non-send", async () => {
    const terminalize = vi.fn(async () => ({}));

    await expect(
      failNoticeAttemptBeforeDispatch(
        { terminalize } as never,
        queuedAttempt,
        "NOTICE_SOURCE_INVALID",
      ),
    ).resolves.toBe(true);

    expect(terminalize).toHaveBeenCalledWith(queuedAttempt.id, {
      outcome: "failed_worker",
      outcomeReason: "NOTICE_SOURCE_INVALID",
      generatedFileUri: null,
      submittedAt: null,
      workerCorrelationId: null,
    });
  });

  it("does not change a terminal attempt on redelivery", async () => {
    const terminalize = vi.fn(async () => ({}));

    await expect(
      failNoticeAttemptBeforeDispatch(
        { terminalize } as never,
        { ...queuedAttempt, outcome: "failed_worker" as const },
        "NOTICE_SOURCE_INVALID",
      ),
    ).resolves.toBe(false);
    expect(terminalize).not.toHaveBeenCalled();
  });

  it("refuses to classify an attempt as pre-dispatch after its fence started", async () => {
    const terminalize = vi.fn(async () => ({}));

    await expect(
      failNoticeAttemptBeforeDispatch(
        { terminalize } as never,
        { ...queuedAttempt, dispatchState: "sending" as const },
        "NOTICE_SOURCE_INVALID",
      ),
    ).rejects.toThrow("after dispatch has started");
    expect(terminalize).not.toHaveBeenCalled();
  });

  it("does not persist an unbounded or unsafe failure reason", async () => {
    const terminalize = vi.fn(async () => ({}));

    await expect(
      failNoticeAttemptBeforeDispatch(
        { terminalize } as never,
        queuedAttempt,
        "patient name must never be copied into this field",
      ),
    ).rejects.toThrow("not a safe code");
    expect(terminalize).not.toHaveBeenCalled();
  });
});
