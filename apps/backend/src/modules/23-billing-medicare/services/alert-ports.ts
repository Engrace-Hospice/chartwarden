/** Shared alert ports used by M23 jobs, outbox consumers and clearinghouse notices. */
export interface WorkerAlertPort {
  dispatch(input: {
    readonly alertCode: string;
    readonly severity: string;
    readonly organizationId: string;
    readonly payload: Record<string, unknown>;
  }): Promise<void>;
}

/** The platform operations sink shape, kept independent of any consumer implementation. */
export type NoticeOpsSink = (notice: {
  readonly kind: string;
  readonly summary: string;
  readonly details: Readonly<Record<string, unknown>>;
  readonly correlationId: string;
}) => void;
