// @chartwarden/scheduling — the pure scheduling-lifecycle domain (§2.2 / §2.3 / §7.7, M17-T03).
//
// The IO-free state machines + materializer the M17 service layer (M17-T07) composes over the Drizzle write
// transaction, and the M17 routes/ABAC + tests reuse: the §2.2.1 visit machine + `visit_state_history`
// append, the §2.2.6 time_off machine, the §2.2.5 availability validator, the §2.2.3 / §7.7 RRULE
// materializer + discontinuation planner, and the §2.2.4 / §7.7 D5 frequency-driven proposal builder +
// proposal status machine (M17-T04). No DB, no Fastify, no cross-module schema import — `@chartwarden/types` +
// the local `@chartwarden/scheduling` policy/rrule/frequency constants only.

export * from "./availability";
export * from "./effects";
export * from "./errors";
export * from "./proposals";
export * from "./reason-floors";
export * from "./recurrence";
export * from "./time";
export * from "./time-off-machine";
export * from "./visit-machine";
