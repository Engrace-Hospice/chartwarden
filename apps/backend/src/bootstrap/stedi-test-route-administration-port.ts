/** Server-composed platform operator capability for the one pinned staging Test route. */
export interface StediTestRouteOperatorContext {
  readonly userId: string;
  readonly membershipId: string;
  readonly organizationId: string;
  readonly roles: readonly string[];
  readonly stepUpRecent: boolean;
  readonly request: {
    readonly correlationId: string;
    readonly requestId?: string;
    readonly sourceIp?: string;
    readonly userAgent?: string;
  };
}

export interface StediTestRouteRecordView {
  readonly id: string;
  readonly status: "approved" | "disabled" | "revoked";
  readonly version: number;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly approvalSource: "operator_reviewed_test_route" | "vendor_written_confirmation";
  readonly approvalReference: string;
  readonly approvedAt: string;
  readonly updatedAt: string;
}

export interface StediTestRoutePreflightView {
  readonly deploymentId: string;
  readonly organizationId: string;
  readonly providerEntityId: string;
  readonly claimId: string;
  readonly accountReference: string;
  readonly credentialReference: string;
  readonly credentialBound: true;
  readonly canonicalPayerId: string;
  readonly externalPayerId: string | null;
  readonly submitterId: string;
  readonly receiverId: string;
  readonly receiverApplicationCode: string;
  readonly routeFingerprint: string | null;
  readonly routeBinding:
    | "unprovisioned"
    | "matches_server_target"
    | "requires_server_config_update"
    | "disabled"
    | "revoked";
  readonly route: StediTestRouteRecordView | null;
  readonly dispatchEnabled: false;
  readonly vendorConfirmation: "not_claimed";
}

export interface StediTestRouteAdministrationPort {
  preflight(operator: StediTestRouteOperatorContext): Promise<StediTestRoutePreflightView>;
  approve(
    operator: StediTestRouteOperatorContext,
    input: { readonly externalPayerId: string; readonly approvalReference: string },
  ): Promise<StediTestRoutePreflightView>;
  disable(
    operator: StediTestRouteOperatorContext,
    input: {
      readonly routeId: string;
      readonly expectedVersion: number;
      readonly ticketRef: string;
    },
  ): Promise<StediTestRouteRecordView>;
  revoke(
    operator: StediTestRouteOperatorContext,
    input: {
      readonly routeId: string;
      readonly expectedVersion: number;
      readonly reasonCode:
        | "account_changed"
        | "route_changed"
        | "vendor_guidance_changed"
        | "operator_request";
      readonly ticketRef: string;
    },
  ): Promise<StediTestRouteRecordView>;
}
