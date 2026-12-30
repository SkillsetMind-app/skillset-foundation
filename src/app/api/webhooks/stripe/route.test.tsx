import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdmin: vi.fn(),
  getStripe: vi.fn(),
  isStripeConfigured: vi.fn(() => true),
  reversalCreate: vi.fn(),
  refundCreate: vi.fn(),
  subscriptionRetrieve: vi.fn(),
  subscriptionCancel: vi.fn(),
  paymentIntentRetrieve: vi.fn(),
  invoicePaymentsList: vi.fn(),
  invoiceRetrieve: vi.fn(),
  disputesList: vi.fn(),
  notifyOps: vi.fn(),
  refundCancelledPlan: vi.fn(),
}));

// Has its own test; here only when it runs and what its failure does.
vi.mock("@/lib/payments/server/cancelled-plan-refund", () => ({
  refundChargeOfCancelledPlan: mocks.refundCancelledPlan,
}));

vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: mocks.getAdmin,
}));

// Observed, not sent: the real helper throttles per event for 5 minutes, which
// would make one test's alert hide the next one's.
vi.mock("@/lib/ops/alert", () => ({
  notifyOps: mocks.notifyOps,
}));

vi.mock("@/lib/payments/server/stripe", () => ({
  getStripeClient: mocks.getStripe,
  isStripeConfigured: mocks.isStripeConfigured,
}));

import { POST } from "@/app/api/webhooks/stripe/route";
import { ACTIVATION_FEE_CHECKOUT_PURPOSE, planById } from "@/data/plans";

type FailurePoint =
  | "payments.upsert"
  | "orders.update"
  | "fulfill_paid_course_access"
  | "payout_ledger.insert"
  | "checkout_locks.delete"
  | "course_subscriptions.update"
  | "certificates.update";

type RefundClaim = {
  state: "pending" | "done";
  plannedAmountMinor: number;
};

type AdminState = {
  mode: "checkout" | "refund";
  failAt?: FailurePoint;
  // Opt-in: the plan subscription row does not exist yet, so its UPDATE matches
  // zero rows (a silent success in PostgREST).
  planRowMissing?: boolean;
  // A row of `enrollments` that the handler's SELECT sees. Before, the fake always
  // returned null here, so the subscription lifecycle exited at
  // `if (!enrollment) return true` without ever exercising the revocation.
  enrollmentRow?: Record<string, unknown> | null;
  // Opt-in: the refund arrived BEFORE the fulfillment wrote the `payments`
  // row, the case where the handler fell into the subscription branch.
  paymentRowMissing?: boolean;
  // Opt-in: the buyer (not the creator) is a guest checkout account, unconfirmed
  // unless guestBuyerConfirmed.
  guestBuyer?: boolean;
  guestBuyerConfirmed?: boolean;
  // Opt-in: the Auth sign-in link fails.
  signInLinkFails?: boolean;
  // Opt-in: the shared guest checkout Auth e-mail ceiling is reached.
  authEmailLimited?: boolean;
  // Opt-in: the buyer is an unconfirmed account made some other way.
  buyerUnconfirmed?: boolean;
  // Opt-in: replacing that account's password fails.
  passwordReplaceFails?: boolean;
  doneEvents: Set<string>;
  refundClaims: Record<string, RefundClaim>;
  ledger: Record<string, unknown>;
  rpcCalls: Array<{ name: string; args: Record<string, unknown> }>;
  userUpdates: Array<Record<string, unknown>>;
  enrollmentUpdates: Array<Record<string, unknown>>;
  enrollmentInserts: Array<Record<string, unknown>>;
  planSubscriptions: Array<Record<string, unknown>>;
  orderRow: Record<string, unknown>;
  couponReservation?: "reserved" | "released" | "redeemed";
  // Course and buyer saved on the reservation; default: this sale (course_1/user_1).
  reservationSale?: { course_id: string; user_id: string };
  // stripe_connect_status of the teacher_1 row (acct_teacher).
  connectStatus?: string;
  // The course_subscriptions row that invoice.paid already saved (by id).
  savedCourseSubscription?: Record<string, unknown>;
  checkoutLock?: { lock_key: string; order_id: string } | null;
  afterCheckoutLockRead?: () => void;
  // Another transaction commits after the handler's read and before the atomic
  // RPC (close_unpaid_course_order/settle_paid_course_order) locks the order.
  beforeOrderTransaction?: () => void;
  // How many reservations became 'redeemed' (the coupon's redeemed_count).
  couponRedemptions: number;
  saleRows?: Record<string, Array<Record<string, unknown>>>;
  paymentWrites: Array<Record<string, unknown>>;
  orderWrites: Array<Record<string, unknown>>;
  // payout_ledger ids written in checkout mode, so a redelivery meets the
  // same re-arm gate it would in production.
  ledgerIds: Set<string>;
  // The buyer's certificate for this course, and how many writes changed it.
  certificate: Record<string, unknown>;
  certificateWrites: number;
};

type Filter = { column: string; value: unknown };

function baseLedger() {
  return {
    id: "order_1",
    status: "released",
    kind: "course_one_time",
    subscription_id: null,
    transfer_id: "tr_1",
    transfer_amount_minor: 8000,
    gross_amount_minor: 10000,
    net_amount_minor: 8000,
    transfer_reversed_amount_minor: 0,
    refund_reversal_claims: {},
    order_id: "order_1",
    course_id: "course_1",
    teacher_id: "teacher_1",
  };
}

function createAdmin(
  mode: AdminState["mode"],
  failAt?: FailurePoint,
  planRowMissing?: boolean,
) {
  const state: AdminState = {
    mode,
    failAt,
    planRowMissing,
    doneEvents: new Set(),
    refundClaims: {},
    ledger: baseLedger(),
    rpcCalls: [],
    userUpdates: [],
    enrollmentUpdates: [],
    enrollmentInserts: [],
    planSubscriptions: [],
    orderRow: {
      id: "order_1",
      user_id: "user_1",
      course_id: "course_1",
      teacher_id: "teacher_1",
      teacher_stripe_connected_account_id: "acct_teacher",
      checkout_session_id: "cs_1",
      payout_model: "direct_charge",
      amount_minor: 10000,
      currency: "USD",
      platform_fee_bps: 1000,
      status: "pending",
    },
    paymentWrites: [],
    orderWrites: [],
    couponRedemptions: 0,
    ledgerIds: new Set(),
    certificate: { enrollment_id: "user_1__course_1", status: "issued" },
    certificateWrites: 0,
  };

  class Query {
    private operation: "select" | "upsert" | "update" | "insert" | "delete" =
      "select";
    private values: Record<string, unknown> = {};
    private filters: Filter[] = [];
    private ignoreDuplicates = false;
    private orFilters: string[] = [];

    constructor(private readonly table: string) {}

    select() {
      return this;
    }

    upsert(values: Record<string, unknown>, options?: { ignoreDuplicates?: boolean }) {
      this.operation = "upsert";
      this.values = values;
      this.ignoreDuplicates = Boolean(options?.ignoreDuplicates);
      return this;
    }

    update(values: Record<string, unknown>) {
      this.operation = "update";
      this.values = values;
      return this;
    }

    insert(values: Record<string, unknown>) {
      this.operation = "insert";
      this.values = values;
      return this;
    }

    delete() {
      this.operation = "delete";
      return this;
    }

    eq(column: string, value: unknown) {
      this.filters.push({ column, value });
      return this;
    }

    // Same filter semantics as eq for this fake; the activation-fee stamp uses
    // .is(column, null) to stay idempotent.
    is(column: string, value: unknown) {
      this.filters.push({ column, value });
      return this;
    }

    or(filter: string) {
      this.orFilters.push(filter);
      return this;
    }

    in(column: string, values: unknown[]) {
      this.filters.push({ column, value: values });
      return this;
    }

    limit() {
      return this;
    }

    maybeSingle() {
      return Promise.resolve(this.evaluate(true));
    }

    then<TResult1 = unknown, TResult2 = never>(
      onfulfilled?: ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ) {
      return Promise.resolve(this.evaluate(false)).then(onfulfilled, onrejected);
    }

    private filterValue(column: string) {
      return this.filters.find((filter) => filter.column === column)?.value;
    }

    private evaluate(single: boolean) {
      if (this.operation !== "select") {
        const point = `${this.table}.${this.operation}`;
        if (state.failAt === point) {
          return { data: null, error: { message: `forced ${point} failure` } };
        }

        if (this.table === "processed_stripe_events") {
          const eventId = String(
            this.values.stripe_event_id ?? this.filterValue("stripe_event_id") ?? "",
          );
          if (this.operation === "update" && this.values.status === "done") {
            state.doneEvents.add(eventId);
          }
          return {
            data:
              this.operation === "upsert"
                ? state.saleRows && state.doneEvents.has(eventId) ? [] : [{ stripe_event_id: eventId }]
                : null,
            error: null,
          };
        }

        const rows = state.saleRows?.[this.table];
        if (rows) {
          if (this.operation === "update") {
            rows.filter((row) => this.filters.every(({ column, value }) => row[column] === value))
              .forEach((row) => Object.assign(row, this.values));
          } else if (this.operation === "insert" || this.operation === "upsert") {
            const existing = rows.find((row) => row.id === this.values.id);
            if (!existing) rows.push({ ...this.values });
            else if (!this.ignoreDuplicates) Object.assign(existing, this.values);
          }
        }

        if (
          state.mode === "refund" &&
          this.table === "payout_ledger" &&
          this.filterValue("id") === "order_1" &&
          this.operation === "update"
        ) {
          Object.assign(state.ledger, this.values);
        }

        if (this.table === "enrollments" && this.operation === "update") {
          // Filters that miss the row update zero rows, like PostgREST would.
          const matches = this.filters
            .filter(({ column }) => column === "source" || column === "subscription_id")
            .every(({ column, value }) => state.enrollmentRow?.[column] === value);
          if (matches) {
            // Modelo do trigger SQL; atomicidade real e provada no smoke SQL.
            if (this.values.status === "refunded" && state.certificate.status === "issued") {
              if (state.failAt === "certificates.update") {
                return { data: null, error: { message: "forced certificate trigger failure" } };
              }
              Object.assign(state.certificate, { status: "refund_revoked" });
              state.certificateWrites += 1;
            }
            state.enrollmentUpdates.push({ ...this.values, id: this.filterValue("id") });
            if (state.enrollmentRow) Object.assign(state.enrollmentRow, this.values);
          }
        }

        if (this.table === "enrollments" && this.operation === "insert") {
          state.enrollmentInserts.push({ ...this.values });
        }

        if (this.table === "payout_ledger" && this.operation === "insert") {
          state.ledgerIds.add(String(this.values.id));
        }

        // An update lands only when every filter matches the row, like PostgREST.
        if (this.table === "certificates" && this.operation === "update") {
          const row = state.certificate;
          if (this.filters.every(({ column, value }) => row[column] === value)) {
            Object.assign(row, this.values);
            state.certificateWrites += 1;
          }
        }

        if (this.table === "payments") state.paymentWrites.push({ ...this.values });
        if (this.table === "orders") state.orderWrites.push({ ...this.values });
        if (this.table === "checkout_locks" && this.operation === "delete" && state.checkoutLock) {
          const row: Record<string, unknown> = state.checkoutLock;
          if (this.filters.every(({ column, value }) => row[column] === value)) {
            state.checkoutLock = null;
          }
        }

        // The saved row now applies to the next events of this subscription.
        if (this.table === "course_subscriptions" && this.operation === "upsert") {
          const previous = state.savedCourseSubscription?.id === this.values.id ? state.savedCourseSubscription : {};
          state.savedCourseSubscription = { ...previous, ...this.values };
        }

        if (this.table === "subscriptions" && this.operation === "upsert") {
          const existing = state.planSubscriptions.find((row) => row.id === this.values.id);
          if (existing) Object.assign(existing, this.values);
          else state.planSubscriptions.push({ ...this.values });
        }

        if (this.table === "users" && this.operation === "update") {
          // The account.updated guard: a "disconnected" row does not match.
          const blocked = this.orFilters.includes("stripe_connect_status.is.null,stripe_connect_status.neq.disconnected")
            && state.connectStatus === "disconnected";
          if (blocked) return { data: [], error: null };
          state.userUpdates.push({
            ...this.values,
            stripe_connected_account_id: this.filterValue(
              "stripe_connected_account_id",
            ),
          });
          // acct_teacher is teacher_1's account; any other account matches zero rows.
          if (this.filterValue("stripe_connected_account_id") === "acct_teacher") {
            if (typeof this.values.stripe_connect_status === "string") {
              state.connectStatus = this.values.stripe_connect_status;
            }
            return { data: [{ uid: "teacher_1" }], error: null };
          }
          return { data: [], error: null };
        }

        // The plan past_due write reads its row back, so it needs a real row
        // here -- the default null below is exactly the zero-row case it guards.
        if (this.table === "subscriptions" && this.operation === "update") {
          return {
            data: state.planRowMissing ? null : { id: this.filterValue("id"), user_id: "teacher_1" },
            error: null,
          };
        }

        return { data: null, error: null };
      }

      let data: Record<string, unknown> | null = null;
      if (state.saleRows && this.table === "processed_stripe_events") {
        return {
          data: { status: state.doneEvents.has(String(this.filterValue("stripe_event_id"))) ? "done" : "failed" },
          error: null,
        };
      }
      const rows = state.saleRows?.[this.table];
      if (rows) {
        const matches = rows.filter((row) => this.filters.every(({ column, value }) => row[column] === value));
        // A SELECT response is a snapshot, not a reference to a later committed row.
        const snapshots = matches.map((row) => ({ ...row }));
        return { data: single ? snapshots[0] ?? null : snapshots, error: null };
      }
      if (this.table === "subscriptions") {
        const statuses = this.filterValue("status") as unknown[] | undefined;
        return {
          data: state.planSubscriptions.filter((row) =>
            row.user_id === this.filterValue("user_id") && (!statuses || statuses.includes(row.status)),
          ),
          error: null,
        };
      }
      if (this.table === "orders") {
        // By the metadata id or by the session saved on the order: every filter has to match.
        const row = state.orderRow;
        data = this.filters.every(({ column, value }) => row[column] === value) ? { ...row } : null;
      } else if (this.table === "checkout_locks") {
        data = state.checkoutLock && this.filterValue("lock_key") === state.checkoutLock.lock_key
          ? { ...state.checkoutLock } : null;
        // A new attempt can claim the key after this snapshot, before DELETE.
        const afterRead = state.afterCheckoutLockRead;
        state.afterCheckoutLockRead = undefined;
        afterRead?.();
      } else if (this.table === "courses") {
        // Only course_1 exists; any other id finds no course.
        data = this.filterValue("id") !== "course_1" ? null : {
          id: "course_1",
          owner_id: "teacher_1",
          title: "Course",
          category: "Clinical Psychology & Approaches",
          cover_image_url: null,
          stripe_connected_account_id: "acct_teacher",
        };
      } else if (this.table === "course_subscriptions") {
        const saved = state.savedCourseSubscription;
        data = saved && this.filterValue("id") === saved.id ? { ...saved } : null;
      } else if (this.table === "enrollments") {
        data = state.enrollmentRow ?? null;
      } else if (this.table === "course_coupon_reservations") {
        // The only existing reservation is res_1 (key order_id), on coupon coupon_1.
        data = state.couponReservation && this.filterValue("order_id") === "res_1"
          ? { coupon_id: "coupon_1", user_id: state.reservationSale?.user_id ?? "user_1" }
          : null;
      } else if (this.table === "course_coupons") {
        data = this.filterValue("id") === "coupon_1"
          ? { id: "coupon_1", course_id: state.reservationSale?.course_id ?? "course_1" }
          : null;
      } else if (
        this.table === "payments"
        && state.mode === "refund"
        && !state.paymentRowMissing
      ) {
        data = {
          id: "pi_1",
          order_id: "order_1",
          user_id: "user_1",
          course_id: "course_1",
        };
      } else if (this.table === "payout_ledger" && state.mode === "refund") {
        // Refunds resolve the ledger by id; disputes only know the payment
        // intent, so they look it up by payment_id.
        const matched =
          this.filterValue("id") === "order_1"
          || this.filterValue("payment_id") === "pi_1";
        data = matched ? { ...state.ledger } : null;
      } else if (this.table === "payout_ledger" && state.ledgerIds.has(String(this.filterValue("id")))) {
        data = { id: this.filterValue("id") };
      }

      return {
        data: single ? data : data ? [data] : [],
        error: null,
      };
    }
  }

  type RpcResult = { data: unknown; error: { message: string } | null };

  // The committed order that the RPC locks: the persisted row when there are saleRows.
  function committedOrder(id: unknown): Record<string, unknown> | null {
    const rows = state.saleRows?.orders;
    if (rows) return rows.find((row) => row.id === id) ?? null;
    return state.orderRow.id === id ? state.orderRow : null;
  }

  // The same binding that both RPCs check on the locked row.
  function lockedOrderMatches(row: Record<string, unknown>, args: Record<string, unknown>): boolean {
    const saved = row.teacher_stripe_connected_account_id;
    const accountMatches = row.payout_model === "direct_charge"
      ? typeof saved === "string" && saved !== "" && args.p_connected_account_id === saved
      : (row.payout_model === "separate_charges_and_transfers" || row.payout_model === "destination_charge")
        && args.p_connected_account_id === null;
    return typeof row.checkout_session_id === "string" && row.checkout_session_id !== ""
      && row.checkout_session_id === args.p_session_id && accountMatches;
  }

  // Each RPC is a whole transaction: it decides on the fresh row and writes everything
  // or nothing. A forced failure in the middle returns an error with no effect.
  function closeUnpaidOrder(args: Record<string, unknown>): RpcResult {
    const row = committedOrder(args.p_order_id);
    if (!row) return { data: "missing", error: null };
    if (!lockedOrderMatches(row, args)) return { data: null, error: { message: "CHECKOUT_ORDER_MISMATCH" } };
    if (!["pending", "failed", "cancelled"].includes(String(row.status))) return { data: "settled", error: null };
    if (state.couponReservation === "redeemed") return { data: "settling", error: null };
    if (state.failAt === "checkout_locks.delete" || state.failAt === "orders.update") {
      return { data: null, error: { message: `forced ${state.failAt} failure` } };
    }
    if (state.couponReservation === "reserved") state.couponReservation = "released";
    const lock = state.checkoutLock;
    if (lock && lock.lock_key === `${row.user_id}__${row.course_id}` && lock.order_id === row.id) {
      state.checkoutLock = null;
    }
    const write = { status: args.p_status, updated_at: new Date().toISOString() };
    Object.assign(row, write);
    state.orderWrites.push({ ...write });
    return { data: "closed", error: null };
  }

  function settlePaidOrder(args: Record<string, unknown>): RpcResult {
    const row = committedOrder(args.p_order_id);
    if (!row) return { data: null, error: { message: "CHECKOUT_ORDER_NOT_FOUND" } };
    if (!lockedOrderMatches(row, args)) return { data: null, error: { message: "CHECKOUT_ORDER_MISMATCH" } };
    if (row.status === "refunded" || row.status === "partially_refunded") return { data: "refunded", error: null };
    if (row.status === "paid") {
      const saved = row.payment_intent_id;
      if (typeof saved === "string" && saved !== "" && saved !== args.p_payment_intent_id) {
        return { data: null, error: { message: "ORDER_PAYMENT_CONFLICT" } };
      }
      return { data: "paid", error: null };
    }
    if (row.status === "failed" || row.status === "cancelled") return { data: "closed", error: null };
    if (row.status !== "pending") return { data: null, error: { message: "ORDER_STATUS_UNEXPECTED" } };
    // Mirror the SQL guard: a released reservation cannot be redeemed.
    if (state.couponReservation === "released") {
      return { data: null, error: { message: "COUPON_RESERVATION_RELEASED" } };
    }
    if (state.failAt === "orders.update") return { data: null, error: { message: "forced orders.update failure" } };
    if (state.couponReservation === "reserved") {
      state.couponReservation = "redeemed";
      state.couponRedemptions += 1;
    }
    const ts = new Date().toISOString();
    const write = {
      status: "paid",
      checkout_session_id: args.p_session_id,
      payment_intent_id: args.p_payment_intent_id,
      ...(args.p_receipt_url ? { receipt_url: args.p_receipt_url } : {}),
      paid_at: ts,
      updated_at: ts,
    };
    Object.assign(row, write);
    state.orderWrites.push({ ...write });
    return { data: "settled", error: null };
  }

  const admin = {
    from: vi.fn((table: string) => new Query(table)),
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ name, args });
      if (name === "close_unpaid_course_order" || name === "settle_paid_course_order") {
        const concurrent = state.beforeOrderTransaction;
        state.beforeOrderTransaction = undefined;
        concurrent?.();
        return name === "close_unpaid_course_order" ? closeUnpaidOrder(args) : settlePaidOrder(args);
      }
      if (name === "release_course_coupon_reservation" && state.couponReservation === "reserved") {
        state.couponReservation = "released";
      }
      if (name === "finalize_course_coupon_reservation" && state.couponReservation) {
        // Mirror the SQL guard: a released reservation cannot be redeemed.
        if (state.couponReservation === "released") {
          return { data: null, error: { message: "COUPON_RESERVATION_RELEASED" } };
        }
        state.couponReservation = "redeemed";
      }
      if (name === "enforce_rate_limit" && state.authEmailLimited && args.p_key === "guest_auth_email_global") {
        return { data: null, error: { message: "RATE_LIMIT" } };
      }
      if (name === "fulfill_paid_course_access" && state.failAt === name) {
        return { data: null, error: { message: "enrollment RPC unavailable" } };
      }
      if (name === "fulfill_paid_course_access" && state.saleRows) {
        state.enrollmentRow = {
          status: "active", source: args.p_source, subscription_id: args.p_subscription_id,
          progress_percent: 0,
        };
      }
      if (name === "claim_payout_transfer_reversal") {
        const claimKey = String(args.p_claim_key);
        const existing = state.refundClaims[claimKey];
        if (existing?.state === "done") {
          return {
            data: {
              claimKey,
              state: "done",
              plannedAmountMinor: existing.plannedAmountMinor,
              shouldExecute: false,
              redelivery: true,
              action: "skip",
              planned_amount_minor: 0,
            },
            error: null,
          };
        }
        if (existing?.state === "pending") {
          return {
            data: {
              claimKey,
              state: "pending",
              plannedAmountMinor: existing.plannedAmountMinor,
              shouldExecute: true,
              redelivery: true,
              action: "execute",
              planned_amount_minor: existing.plannedAmountMinor,
            },
            error: null,
          };
        }

        const target = Number(args.p_target_amount_minor || 0);
        const reversed = Number(state.ledger.transfer_reversed_amount_minor || 0);
        const planned = Math.max(0, target - reversed);
        if (planned <= 0) {
          return {
            data: {
              claimKey,
              state: "done",
              plannedAmountMinor: 0,
              targetAmountMinor: target,
              shouldExecute: false,
              redelivery: false,
              action: "skip",
              planned_amount_minor: 0,
            },
            error: null,
          };
        }

        state.refundClaims[claimKey] = {
          state: "pending",
          plannedAmountMinor: planned,
        };
        state.ledger.transfer_reversed_amount_minor = reversed + planned;
        return {
          data: {
            claimKey,
            state: "pending",
            plannedAmountMinor: planned,
            targetAmountMinor: target,
            shouldExecute: true,
            redelivery: false,
            action: "execute",
            planned_amount_minor: planned,
          },
          error: null,
        };
      }

      if (name === "complete_payout_transfer_reversal") {
        const claimKey = String(args.p_claim_key);
        const claim = state.refundClaims[claimKey];
        if (claim?.state === "pending") {
          claim.state = "done";
        }
      }

      return { data: null, error: null };
    }),
    auth: {
      admin: {
        // The course owner (teacher_1) has their own address, so an email
        // that reaches the wrong person shows up as the wrong recipient.
        getUserById: vi.fn(async (uid: string) => {
          const guest = state.guestBuyer && uid !== "teacher_1";
          return {
            data: {
              user: {
                id: uid,
                email: uid === "teacher_1" ? "creator@example.test" : "buyer@example.test",
                app_metadata: guest ? { created_via: "guest_checkout" } : { provider: "email" },
                email_confirmed_at: (guest && !state.guestBuyerConfirmed) || (state.buyerUnconfirmed && uid !== "teacher_1")
                  ? null
                  : "2026-01-01T00:00:00.000Z",
              },
            },
            error: null,
          };
        }),
        // The one-use sign-in link: minted here, delivered by Resend.
        generateLink: vi.fn(async (_input: { type: string; email: string }) => (state.signInLinkFails
          ? { data: { properties: null, user: null }, error: { code: "unexpected_failure", status: 503 } }
          : { data: { properties: { hashed_token: "hash-1" }, user: { id: "user_1", user_metadata: {} } }, error: null })),
        updateUserById: vi.fn(async (_uid: string, _attributes: Record<string, unknown>) => (state.passwordReplaceFails
          ? { data: { user: null }, error: { message: "update failed", status: 500 } }
          : { data: { user: {} }, error: null })),
      },
    },
    state,
  };

  return admin;
}

// Fulfilment is an RPC now, so "enrollment written" means "RPC called".
function fulfillCalls(admin: ReturnType<typeof createAdmin>) {
  return admin.state.rpcCalls.filter((call) => call.name === "fulfill_paid_course_access");
}

function checkoutEvent() {
  return {
    id: "evt_checkout",
    type: "checkout.session.completed",
    account: "acct_teacher",
    data: {
      object: {
        id: "cs_1",
        mode: "payment",
        payment_status: "paid",
        payment_intent: "pi_1",
        amount_total: 10000,
        currency: "usd",
        metadata: {
          orderId: "order_1",
          courseId: "course_1",
          userId: "user_1",
          teacherId: "teacher_1",
          connectedAccountId: "acct_teacher",
        } as Record<string, string>,
      },
    },
  };
}

function refundEvent(eventId: string, refundedAmountMinor: number) {
  return {
    id: eventId,
    type: "charge.refunded",
    data: {
      object: {
        id: "ch_1",
        payment_intent: "pi_1",
        amount: 10000,
        amount_refunded: refundedAmountMinor,
        refunded: false,
      },
    },
  };
}

function failedInvoiceEvent() {
  return {
    id: "evt_invoice_failed",
    type: "invoice.payment_failed",
    account: "acct_teacher",
    data: {
      object: {
        id: "in_1",
        parent: {
          subscription_details: { subscription: "sub_1" },
        },
      },
    },
  };
}

// Plan subscriptions live on the platform, so their events carry no `account`.
function failedPlanInvoiceEvent() {
  return {
    id: "evt_plan_invoice_failed",
    type: "invoice.payment_failed",
    data: {
      object: {
        id: "in_plan_1",
        parent: {
          subscription_details: { subscription: "sub_plan_1" },
        },
      },
    },
  };
}

function paidInvoiceEvent() {
  return {
    id: "evt_invoice_paid",
    type: "invoice.paid",
    account: "acct_teacher",
    data: {
      object: {
        id: "in_paid_1",
        amount_paid: 10_000,
        currency: "usd",
        payment_intent: "pi_paid_1",
        parent: {
          subscription_details: { subscription: "sub_1" },
        },
      },
    },
  };
}

// A one-time activation fee session. It deliberately carries NO orderId /
// courseId / userId: those belong to course sales, and their absence is exactly
// what used to wedge this webhook when mode was "payment" rather than
// "subscription".
function activationFeeEvent() {
  return {
    id: "evt_activation",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_activation_1",
        mode: "payment",
        payment_status: "paid",
        payment_intent: "pi_activation_1",
        metadata: {
          uid: "teacher_1",
          purpose: ACTIVATION_FEE_CHECKOUT_PURPOSE,
        },
      },
    },
  };
}

// A refund of the activation fee. It is a PLATFORM charge, so it has no row in
// `payments` and no payout_ledger entry — the handler must recognise it by
// metadata alone, which Stripe copies from the PaymentIntent onto the charge.
function activationRefundEvent() {
  return {
    id: "evt_activation_refund",
    type: "charge.refunded",
    data: {
      object: {
        id: "ch_activation_1",
        payment_intent: "pi_activation_1",
        amount: 2500,
        amount_refunded: 2500,
        currency: "usd",
        refunded: true,
        metadata: {
          uid: "teacher_1",
          purpose: ACTIVATION_FEE_CHECKOUT_PURPOSE,
        },
      },
    },
  };
}

async function postEvent(event: Record<string, unknown>) {
  return POST(
    new Request("http://localhost/api/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": "test_signature" },
      body: JSON.stringify({ livemode: true, ...event }),
    }),
  );
}

describe("Stripe webhook financial integrity", () => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_fixture");
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_connect_test";
    mocks.getAdmin.mockReset();
    mocks.reversalCreate.mockReset().mockResolvedValue({ id: "trr_1" });
    mocks.refundCreate.mockReset();
    mocks.subscriptionRetrieve.mockReset().mockResolvedValue({
      metadata: { purpose: "course_subscription" },
    });
    mocks.subscriptionCancel.mockReset().mockResolvedValue({ status: "canceled" });
    mocks.disputesList.mockReset().mockResolvedValue({ data: [] });
    mocks.notifyOps.mockReset();
    mocks.refundCancelledPlan.mockReset().mockResolvedValue(undefined);
    // Outside the access-email block no case has a Resend key: the sender
    // skips with a warning and never reaches the network.
    vi.stubEnv("RESEND_API_KEY", "");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.isStripeConfigured.mockReturnValue(true);
    mocks.paymentIntentRetrieve
      .mockReset()
      .mockResolvedValue({ latest_charge: null });
    mocks.invoicePaymentsList.mockReset().mockImplementation(async function* () {});
    mocks.invoiceRetrieve.mockReset();
    mocks.getStripe.mockReset().mockReturnValue({
      webhooks: {
        constructEvent: (rawBody: string) => JSON.parse(rawBody),
      },
      paymentIntents: {
        retrieve: mocks.paymentIntentRetrieve,
      },
      invoicePayments: { list: mocks.invoicePaymentsList },
      invoices: { retrieve: mocks.invoiceRetrieve },
      transfers: {
        createReversal: mocks.reversalCreate,
      },
      refunds: { create: mocks.refundCreate },
      subscriptions: {
        retrieve: mocks.subscriptionRetrieve,
        cancel: mocks.subscriptionCancel,
      },
      disputes: { list: mocks.disputesList },
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe("recoverable card declines", () => {
    function declinedPaymentEvent() {
      return {
        id: "evt_card_declined",
        type: "payment_intent.payment_failed",
        account: "acct_teacher",
        data: { object: {
          id: "pi_1",
          status: "requires_payment_method",
          metadata: { orderId: "order_1" },
          last_payment_error: { code: "card_declined", decline_code: "insufficient_funds" },
        } },
      };
    }

    function pendingCouponCheckout() {
      const admin = createAdmin("checkout");
      admin.state.couponReservation = "reserved";
      admin.state.checkoutLock = { lock_key: "user_1__course_1", order_id: "order_1" };
      mocks.getAdmin.mockReturnValue(admin);
      return admin;
    }

    it("keeps the order, lock and coupon reservation when the card can be retried", async () => {
      const admin = pendingCouponCheckout();

      expect((await postEvent(declinedPaymentEvent())).status).toBe(200);

      // Only the reason is written: the status does not move.
      expect(admin.state.orderWrites).toEqual([{ last_decline_code: "insufficient_funds", last_decline_at: expect.any(String) }]);
      expect(admin.state.couponReservation).toBe("reserved");
      expect(admin.state.checkoutLock?.order_id).toBe("order_1");
      expect(admin.state.rpcCalls).not.toContainEqual(expect.objectContaining({
        name: "release_course_coupon_reservation",
      }));
      expect(fulfillCalls(admin)).toHaveLength(0);
      expect(admin.state.doneEvents.has("evt_card_declined")).toBe(true);
    });

    it("fulfills the same session once after a decline followed by successful payment", async () => {
      const admin = pendingCouponCheckout();

      expect((await postEvent(declinedPaymentEvent())).status).toBe(200);
      expect((await postEvent(checkoutEvent())).status).toBe(200);
      expect(admin.state.couponReservation).toBe("redeemed");
      expect(admin.state.orderWrites).toContainEqual(expect.objectContaining({ status: "paid" }));
      expect(fulfillCalls(admin)).toHaveLength(1);

      // Out-of-order delivery of the decline must not undo a later success.
      expect((await postEvent({ ...declinedPaymentEvent(), id: "evt_late_decline" })).status).toBe(200);
      expect((await postEvent({ ...checkoutEvent(), id: "evt_completed_again" })).status).toBe(200);
      expect(admin.state.couponReservation).toBe("redeemed");
      expect(admin.state.orderWrites.every((write) => write.status === "paid" || !("status" in write))).toBe(true);
      expect(fulfillCalls(admin)).toHaveLength(1);
    });

    it.each([
      ["checkout.session.expired", "cancelled"],
      ["checkout.session.async_payment_failed", "failed"],
    ])("still releases the abandoned checkout on %s", async (type, status) => {
      const admin = pendingCouponCheckout();
      await postEvent(declinedPaymentEvent());

      const completed = checkoutEvent();
      const response = await postEvent({
        ...completed,
        id: "evt_terminal",
        type,
        data: { object: { ...completed.data.object, payment_status: "unpaid" } },
      });

      expect(response.status).toBe(200);
      expect(admin.state.couponReservation).toBe("released");
      expect(admin.state.checkoutLock).toBeNull();
      expect(admin.state.orderWrites).toEqual([
        expect.objectContaining({ last_decline_code: "insufficient_funds" }),
        expect.objectContaining({ status }),
      ]);
      expect(fulfillCalls(admin)).toHaveLength(0);
    });
  });

  describe.each([
    ["checkout.session.expired", "cancelled"],
    ["checkout.session.async_payment_failed", "failed"],
  ])("saved order binding for %s", (type, status) => {
    function terminalEvent() {
      const event = checkoutEvent();
      event.type = type;
      event.data.object.payment_status = "unpaid";
      return event;
    }

    function pendingCheckout() {
      const admin = createAdmin("checkout");
      admin.state.couponReservation = "reserved";
      admin.state.checkoutLock = { lock_key: "user_1__course_1", order_id: "order_1" };
      mocks.getAdmin.mockReturnValue(admin);
      return admin;
    }

    it.each([
      ["another session", { checkout_session_id: "cs_other" }],
      ["unattached session", { checkout_session_id: null }],
      ["another account", { teacher_stripe_connected_account_id: "acct_other" }],
      ["missing direct account", { teacher_stripe_connected_account_id: null }],
      ["unknown payout model", { payout_model: "unknown" }],
      ["connected event for a platform charge", { payout_model: "destination_charge" }],
    ])("rejects %s without releasing the order, coupon or lock", async (_label, patch) => {
      const admin = pendingCheckout();
      Object.assign(admin.state.orderRow, patch);
      const event = terminalEvent();

      expect((await postEvent(event)).status).toBe(500);

      expect(admin.state.orderWrites).toEqual([]);
      expect(admin.state.couponReservation).toBe("reserved");
      expect(admin.state.checkoutLock?.order_id).toBe("order_1");
      expect(admin.state.rpcCalls).not.toContainEqual(expect.objectContaining({
        name: "release_course_coupon_reservation",
      }));
      expect(admin.state.paymentWrites).toEqual([]);
      expect(fulfillCalls(admin)).toHaveLength(0);
      expect(admin.state.doneEvents.has(event.id)).toBe(false);
    });

    it("rejects a platform event for a direct charge", async () => {
      const admin = pendingCheckout();
      const event = terminalEvent();
      delete (event as { account?: string }).account;

      expect((await postEvent(event)).status).toBe(500);
      expect(admin.state.orderWrites).toEqual([]);
      expect(admin.state.couponReservation).toBe("reserved");
      expect(admin.state.checkoutLock?.order_id).toBe("order_1");
      expect(admin.state.doneEvents.has(event.id)).toBe(false);
    });

    it("does not bypass the order binding for a subscription session carrying an order ID", async () => {
      const admin = pendingCheckout();
      const event = terminalEvent();
      event.data.object.mode = "subscription";
      event.data.object.id = "cs_unrelated_subscription";

      expect((await postEvent(event)).status).toBe(500);
      expect(admin.state.orderWrites).toEqual([]);
      expect(admin.state.couponReservation).toBe("reserved");
      expect(admin.state.checkoutLock?.order_id).toBe("order_1");
      expect(admin.state.doneEvents.has(event.id)).toBe(false);
    });

    it("does not require a settled amount or currency to release an unpaid session", async () => {
      const admin = pendingCheckout();
      Object.assign(admin.state.orderRow, { amount_minor: 20000, currency: "EUR" });

      expect((await postEvent(terminalEvent())).status).toBe(200);
      expect(admin.state.orderWrites).toEqual([expect.objectContaining({ status })]);
      expect(admin.state.couponReservation).toBe("released");
      expect(admin.state.checkoutLock).toBeNull();
    });

    it("retries after the server attaches the saved session", async () => {
      const admin = pendingCheckout();
      admin.state.orderRow.checkout_session_id = null;
      const event = terminalEvent();

      expect((await postEvent(event)).status).toBe(500);
      expect(admin.state.couponReservation).toBe("reserved");
      expect(admin.state.checkoutLock?.order_id).toBe("order_1");
      expect(admin.state.doneEvents.has(event.id)).toBe(false);

      admin.state.orderRow.checkout_session_id = event.data.object.id;
      expect((await postEvent(event)).status).toBe(200);
      expect(admin.state.orderWrites).toEqual([expect.objectContaining({ status })]);
      expect(admin.state.couponReservation).toBe("released");
      expect(admin.state.checkoutLock).toBeNull();
      expect(admin.state.doneEvents.has(event.id)).toBe(true);
    });

    it.each(["separate_charges_and_transfers", "destination_charge"])(
      "preserves a legitimate %s checkout without optional metadata", async (payoutModel) => {
        const admin = pendingCheckout();
        admin.state.orderRow.payout_model = payoutModel;
        const event = terminalEvent();
        delete (event as { account?: string }).account;
        delete event.data.object.metadata.teacherId;
        delete event.data.object.metadata.connectedAccountId;

        expect((await postEvent(event)).status).toBe(200);
        expect(admin.state.orderWrites).toEqual([expect.objectContaining({ status })]);
        expect(admin.state.couponReservation).toBe("released");
        expect(admin.state.checkoutLock).toBeNull();
      },
    );

    it("uses the account saved on the order, not mutable account metadata", async () => {
      const admin = pendingCheckout();
      admin.state.orderRow.teacher_stripe_connected_account_id = "acct_original";
      const event = terminalEvent();
      event.account = "acct_original";

      expect((await postEvent(event)).status).toBe(200);
      expect(admin.state.orderWrites).toEqual([expect.objectContaining({ status })]);
      expect(admin.state.couponReservation).toBe("released");
      expect(admin.state.checkoutLock).toBeNull();
    });

    it.each(["paid", "refunded"])("preserves a saved %s order and its redeemed coupon", async (savedStatus) => {
      const admin = pendingCheckout();
      admin.state.orderRow.status = savedStatus;
      admin.state.couponReservation = "redeemed";

      expect((await postEvent(terminalEvent())).status).toBe(200);
      expect(admin.state.orderWrites).toEqual([]);
      expect(admin.state.couponReservation).toBe("redeemed");
      expect(admin.state.rpcCalls).not.toContainEqual(expect.objectContaining({
        name: "release_course_coupon_reservation",
      }));
    });

    it.each(["paid", "refunded"])(
      "preserves %s committed after the pending order was read",
      async (settledStatus) => {
        const admin = pendingCheckout();
        admin.state.saleRows = { orders: [admin.state.orderRow] };
        let concurrentCommit = false;
        admin.state.beforeOrderTransaction = () => {
          // Model another handler committing after this handler's pending snapshot.
          admin.state.orderRow.status = settledStatus;
          admin.state.couponReservation = "redeemed";
          concurrentCommit = true;
        };
        const event = terminalEvent();

        const response = await postEvent(event);

        expect(concurrentCommit).toBe(true);
        expect(admin.state.orderRow.status).toBe(settledStatus);
        expect(admin.state.couponReservation).toBe("redeemed");
        expect(admin.state.orderWrites).toEqual([]);
        expect(admin.state.paymentWrites).toEqual([]);
        expect(fulfillCalls(admin)).toHaveLength(0);
        expect(response.status).toBe(200);
        expect(admin.state.doneEvents.has(event.id)).toBe(true);
      },
    );

    it("still closes an unchanged pending order with a persisted row", async () => {
      const admin = pendingCheckout();
      admin.state.saleRows = { orders: [admin.state.orderRow] };

      expect((await postEvent(terminalEvent())).status).toBe(200);

      expect(admin.state.orderRow.status).toBe(status);
      expect(admin.state.couponReservation).toBe("released");
      expect(admin.state.checkoutLock).toBeNull();
      expect(admin.state.orderWrites).toEqual([expect.objectContaining({ status })]);
    });
  });

  describe("checkout lock ownership at the write", () => {
    const terminalEvents = [
      ["checkout.session.completed", "paid"],
      ["checkout.session.expired", "cancelled"],
      ["checkout.session.async_payment_failed", "failed"],
    ] as const;
    const originalLock = { lock_key: "user_1__course_1", order_id: "order_1" };

    function terminalEvent(type: string) {
      const event = checkoutEvent();
      return {
        ...event,
        type,
        data: { object: {
          ...event.data.object,
          payment_status: type === "checkout.session.completed" ? "paid" : "unpaid",
        } },
      };
    }

    it.each(terminalEvents)("keeps a newer attempt that claims between SELECT and DELETE on %s", async (type, status) => {
      const admin = createAdmin("checkout");
      admin.state.checkoutLock = { ...originalLock };
      const newerLock = { ...originalLock, order_id: "order_newer" };
      const supersede = vi.fn(() => { admin.state.checkoutLock = { ...newerLock }; });
      // The paid one reads the lock in the app; the close decides inside the RPC.
      if (type === "checkout.session.completed") admin.state.afterCheckoutLockRead = supersede;
      else admin.state.beforeOrderTransaction = supersede;
      mocks.getAdmin.mockReturnValue(admin);
      const event = terminalEvent(type);

      expect((await postEvent(event)).status).toBe(200);

      expect(supersede).toHaveBeenCalledOnce();
      expect(admin.state.checkoutLock).toEqual(newerLock);
      expect(admin.state.doneEvents).toContain(event.id);
      expect(admin.state.orderWrites).toContainEqual(expect.objectContaining({ status }));
    });

    it.each(terminalEvents)("still removes this attempt's own lock on %s", async (type) => {
      const admin = createAdmin("checkout");
      admin.state.checkoutLock = { ...originalLock };
      mocks.getAdmin.mockReturnValue(admin);
      const event = terminalEvent(type);

      expect((await postEvent(event)).status).toBe(200);
      expect(admin.state.checkoutLock).toBeNull();
      expect(admin.state.doneEvents).toContain(event.id);
      expect(fulfillCalls(admin)).toHaveLength(type === "checkout.session.completed" ? 1 : 0);
      expect(admin.state.paymentWrites).toHaveLength(type === "checkout.session.completed" ? 1 : 0);
    });

    it.each([
      { lock_key: "user_1__course_1", order_id: "order_newer" },
      { lock_key: "user_1__course_other", order_id: "order_1" },
    ])("keeps another lock when fulfilment already exists: %j", async (otherLock) => {
      const admin = createAdmin("checkout");
      admin.state.ledgerIds.add("order_1");
      admin.state.checkoutLock = { ...otherLock };
      mocks.getAdmin.mockReturnValue(admin);
      const event = checkoutEvent();

      expect((await postEvent(event)).status).toBe(200);
      expect(admin.state.checkoutLock).toEqual(otherLock);
      expect(admin.state.doneEvents).toContain(event.id);
      expect(fulfillCalls(admin)).toHaveLength(0);
      expect(admin.state.paymentWrites).toHaveLength(0);
    });

    it.each(terminalEvents)("retries when the matching lock cannot be deleted on %s", async (type) => {
      const admin = createAdmin("checkout", "checkout_locks.delete");
      admin.state.checkoutLock = { ...originalLock };
      mocks.getAdmin.mockReturnValue(admin);
      const event = terminalEvent(type);

      expect((await postEvent(event)).status).toBe(500);
      expect(admin.state.checkoutLock).toEqual(originalLock);
      expect(admin.state.doneEvents).not.toContain(event.id);

      expect((await postEvent(event)).status).toBe(500);
      expect(admin.state.checkoutLock).toEqual(originalLock);
      expect(admin.state.doneEvents).not.toContain(event.id);
      expect(fulfillCalls(admin)).toHaveLength(type === "checkout.session.completed" ? 1 : 0);
      expect(admin.state.paymentWrites).toHaveLength(type === "checkout.session.completed" ? 1 : 0);

      admin.state.failAt = undefined;
      expect((await postEvent(event)).status).toBe(200);
      expect(admin.state.checkoutLock).toBeNull();
      expect(admin.state.doneEvents).toContain(event.id);
      expect(fulfillCalls(admin)).toHaveLength(type === "checkout.session.completed" ? 1 : 0);
      expect(admin.state.paymentWrites).toHaveLength(type === "checkout.session.completed" ? 1 : 0);
    });
  });

  describe("a one-time order closes or settles in a single transaction", () => {
    const ownLock = { lock_key: "user_1__course_1", order_id: "order_1" };

    function couponCheckout() {
      const admin = createAdmin("checkout");
      admin.state.couponReservation = "reserved";
      admin.state.checkoutLock = { ...ownLock };
      mocks.getAdmin.mockReturnValue(admin);
      return admin;
    }

    function closingEvent(type: string) {
      const event = checkoutEvent();
      return { ...event, id: "evt_terminal", type, data: { object: { ...event.data.object, payment_status: "unpaid" } } };
    }

    it.each([
      ["checkout.session.expired", "cancelled"],
      ["checkout.session.async_payment_failed", "failed"],
    ])("rolls back the coupon release and lock removal when %s fails at the last write", async (type, status) => {
      const admin = couponCheckout();
      admin.state.failAt = "orders.update";
      const event = closingEvent(type);

      expect((await postEvent(event)).status).toBe(500);
      expect(admin.state.orderRow.status).toBe("pending");
      expect(admin.state.couponReservation).toBe("reserved");
      expect(admin.state.checkoutLock).toEqual(ownLock);
      expect(admin.state.orderWrites).toEqual([]);
      expect(admin.state.doneEvents.has(event.id)).toBe(false);

      admin.state.failAt = undefined;
      expect((await postEvent(event)).status).toBe(200);
      expect(admin.state.orderRow.status).toBe(status);
      expect(admin.state.couponReservation).toBe("released");
      expect(admin.state.checkoutLock).toBeNull();
    });

    it.each([
      ["checkout.session.expired", { checkout_session_id: "cs_reattached" }],
      ["checkout.session.expired", { teacher_stripe_connected_account_id: "acct_other" }],
      ["checkout.session.completed", { checkout_session_id: "cs_reattached" }],
      ["checkout.session.completed", { teacher_stripe_connected_account_id: "acct_other" }],
    ] as const)("rechecks the saved binding on the locked row for %s: %j", async (type, patch) => {
      const admin = couponCheckout();
      admin.state.beforeOrderTransaction = () => { Object.assign(admin.state.orderRow, patch); };
      const event = type === "checkout.session.completed" ? checkoutEvent() : closingEvent(type);

      expect((await postEvent(event)).status).toBe(500);
      expect(admin.state.orderRow.status).toBe("pending");
      expect(admin.state.couponReservation).toBe("reserved");
      expect(admin.state.couponRedemptions).toBe(0);
      expect(admin.state.checkoutLock).toEqual(ownLock);
      expect(admin.state.orderWrites).toEqual([]);
      expect(admin.state.paymentWrites).toEqual([]);
      expect(fulfillCalls(admin)).toHaveLength(0);
      expect(admin.state.doneEvents.has(event.id)).toBe(false);
    });

    it("keeps a paid order, its coupon and a newer lock when the terminal event arrives later", async () => {
      const admin = couponCheckout();
      expect((await postEvent(checkoutEvent())).status).toBe(200);
      admin.state.checkoutLock = { lock_key: "user_1__course_1", order_id: "order_newer" };

      expect((await postEvent(closingEvent("checkout.session.expired"))).status).toBe(200);
      expect(admin.state.orderRow.status).toBe("paid");
      expect(admin.state.couponReservation).toBe("redeemed");
      expect(admin.state.couponRedemptions).toBe(1);
      expect(admin.state.checkoutLock?.order_id).toBe("order_newer");
      expect(admin.state.orderWrites).toEqual([expect.objectContaining({ status: "paid" })]);
      expect(fulfillCalls(admin)).toHaveLength(1);
    });

    it("alerts and keeps retrying a payment that arrives after the order was closed", async () => {
      const admin = couponCheckout();
      expect((await postEvent(closingEvent("checkout.session.expired"))).status).toBe(200);
      const paid = { ...checkoutEvent(), id: "evt_paid_late" };

      expect((await postEvent(paid)).status).toBe(500);
      expect((await postEvent(paid)).status).toBe(500);

      expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
        event: "stripe.webhook.paid_after_close",
        severity: "critical",
      }));
      expect(admin.state.orderRow.status).toBe("cancelled");
      expect(admin.state.couponReservation).toBe("released");
      expect(admin.state.couponRedemptions).toBe(0);
      expect(admin.state.orderWrites).toEqual([expect.objectContaining({ status: "cancelled" })]);
      expect(admin.state.paymentWrites).toEqual([]);
      expect(fulfillCalls(admin)).toHaveLength(0);
      expect(admin.state.doneEvents.has(paid.id)).toBe(false);
    });

    it.each([false, true])("does not resurrect a refunded order from a paid replay (ledger written: %s)", async (ledgerWritten) => {
      const admin = couponCheckout();
      Object.assign(admin.state.orderRow, { status: "refunded", payment_intent_id: "pi_1" });
      admin.state.couponReservation = "redeemed";
      if (ledgerWritten) admin.state.ledgerIds.add("order_1");

      expect((await postEvent(checkoutEvent())).status).toBe(200);
      expect(admin.state.orderRow.status).toBe("refunded");
      expect(admin.state.orderWrites).toEqual([]);
      expect(admin.state.paymentWrites).toEqual([]);
      expect(fulfillCalls(admin)).toHaveLength(0);
      expect(admin.state.couponRedemptions).toBe(0);
    });

    it("rejects a paid replay carrying a different payment identity", async () => {
      const admin = couponCheckout();
      Object.assign(admin.state.orderRow, {
        status: "paid", payment_intent_id: "pi_original", paid_at: "2026-01-01T00:00:00.000Z",
      });
      admin.state.couponReservation = "redeemed";

      expect((await postEvent(checkoutEvent())).status).toBe(500);
      expect(admin.state.orderRow).toMatchObject({
        status: "paid", payment_intent_id: "pi_original", paid_at: "2026-01-01T00:00:00.000Z",
      });
      expect(admin.state.orderWrites).toEqual([]);
      expect(admin.state.paymentWrites).toEqual([]);
      expect(fulfillCalls(admin)).toHaveLength(0);
      expect(admin.state.doneEvents.has("evt_checkout")).toBe(false);
    });

    it("finishes an interrupted fulfilment without moving paid_at or counting the coupon twice", async () => {
      const admin = couponCheckout();
      admin.state.failAt = "fulfill_paid_course_access";
      expect((await postEvent(checkoutEvent())).status).toBe(500);
      expect(admin.state.orderRow.status).toBe("paid");
      expect(admin.state.couponRedemptions).toBe(1);
      const paidAt = admin.state.orderRow.paid_at;

      admin.state.failAt = undefined;
      expect((await postEvent(checkoutEvent())).status).toBe(200);
      expect(admin.state.orderRow.paid_at).toBe(paidAt);
      expect(admin.state.orderRow.payment_intent_id).toBe("pi_1");
      expect(admin.state.couponReservation).toBe("redeemed");
      expect(admin.state.couponRedemptions).toBe(1);
      expect(admin.state.orderWrites).toHaveLength(1);
      expect(fulfillCalls(admin)).toHaveLength(2);
      expect(admin.state.ledgerIds.has("order_1")).toBe(true);
      expect(admin.state.checkoutLock).toBeNull();
    });

    it.each(["checkout.session.expired", "checkout.session.async_payment_failed"])(
      "leaves a pending order whose coupon was already redeemed to its settlement on %s", async (type) => {
        const admin = couponCheckout();
        admin.state.couponReservation = "redeemed";

        expect((await postEvent(closingEvent(type))).status).toBe(200);
        expect(admin.state.orderRow.status).toBe("pending");
        expect(admin.state.couponReservation).toBe("redeemed");
        expect(admin.state.checkoutLock).toEqual(ownLock);
        expect(admin.state.orderWrites).toEqual([]);

        expect((await postEvent(checkoutEvent())).status).toBe(200);
        expect(admin.state.orderRow.status).toBe("paid");
        expect(admin.state.couponRedemptions).toBe(0);
        expect(fulfillCalls(admin)).toHaveLength(1);
        expect(admin.state.checkoutLock).toBeNull();
      },
    );
  });

  it.each([
    ["sk_live_fixture", false],
    ["rk_live_fixture", false],
  ] as const)("ignores the opposite event mode with %s before claiming it", async (key, livemode) => {
    vi.stubEnv("STRIPE_SECRET_KEY", key);
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    const response = await postEvent({ ...checkoutEvent(), livemode });
    expect(response.status).toBe(200);
    expect(admin.state.enrollmentInserts).toEqual([]);
    expect(await response.json()).toMatchObject({ received: true, ignored: true });
    expect(mocks.getAdmin).not.toHaveBeenCalled();
  });

  it.each(["sk_test_fixture", "rk_test_fixture"])(
    "retries a live event after correcting the configured test key %s", async (key) => {
      vi.stubEnv("STRIPE_SECRET_KEY", key);
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      const event = checkoutEvent();
      expect((await postEvent(event)).status).toBe(503);
      expect(mocks.getAdmin).not.toHaveBeenCalled();
      expect(admin.state.enrollmentInserts).toEqual([]);

      vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_fixture");
      expect((await postEvent(event)).status).toBe(200);
      expect(fulfillCalls(admin)).toHaveLength(1);
    },
  );

  it.each([
    ["sk_live_fixture", true],
    ["rk_live_fixture", true],
    ["sk_test_fixture", false],
    ["rk_test_fixture", false],
    ["  sk_live_fixture\n", true],
  ] as const)("accepts a matching event mode with %s", async (key, livemode) => {
    vi.stubEnv("STRIPE_SECRET_KEY", key);
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    const response = await postEvent({ ...checkoutEvent(), livemode });
    expect(response.status).toBe(200);
    expect(fulfillCalls(admin)).toHaveLength(1);
  });

  it.each(["", "unknown_fixture", "sk_live_bad key", "pk_live_fixture", "sk_live_"])(
    "fails closed when the secret has no usable server mode: %s", async (key) => {
      vi.stubEnv("STRIPE_SECRET_KEY", key);
      const response = await postEvent(checkoutEvent());
      expect(response.status).toBe(503);
      expect(mocks.getAdmin).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["course", { course_id: "course_other" }],
    ["buyer", { user_id: "user_other" }],
    ["session", { checkout_session_id: "cs_other" }],
    ["missing session", { checkout_session_id: null }],
    ["connected account", { teacher_stripe_connected_account_id: "acct_other" }],
    ["missing direct account", { teacher_stripe_connected_account_id: null }],
    ["teacher metadata", { teacher_id: "teacher_other" }],
    ["currency", { currency: "EUR" }],
    ["total", { amount_minor: 20000 }],
    ["unknown payout model", { payout_model: "unknown" }],
    ["platform charge with a connected event", { payout_model: "destination_charge" }],
  ] as const)("rejects a mismatched %s before coupon or financial writes", async (_label, patch) => {
    const admin = createAdmin("checkout");
    Object.assign(admin.state.orderRow, patch);
    mocks.getAdmin.mockReturnValue(admin);
    const response = await postEvent(checkoutEvent());
    expect(response.status).toBe(500);
    expect(admin.state.rpcCalls).not.toContainEqual(expect.objectContaining({
      name: "finalize_course_coupon_reservation",
    }));
    expect(admin.state.rpcCalls).not.toContainEqual(expect.objectContaining({
      name: "settle_paid_course_order",
    }));
    expect(admin.state.paymentWrites).toEqual([]);
    expect(admin.state.orderWrites).toEqual([]);
    expect(admin.state.enrollmentInserts).toEqual([]);
    expect(fulfillCalls(admin)).toEqual([]);
    expect(admin.state.doneEvents).not.toContain("evt_checkout");
  });

  it("validates asynchronous success through the same order binding", async () => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    const event = checkoutEvent();
    event.type = "checkout.session.async_payment_succeeded";
    event.data.object.metadata.connectedAccountId = "acct_forged";
    const response = await postEvent(event);
    expect(response.status).toBe(500);
    expect(admin.state.paymentWrites).toEqual([]);
    expect(admin.state.rpcCalls).toEqual([]);
  });

  it("can retry after the server finishes attaching the checkout session", async () => {
    const admin = createAdmin("checkout");
    admin.state.orderRow.checkout_session_id = null;
    mocks.getAdmin.mockReturnValue(admin);
    expect((await postEvent(checkoutEvent())).status).toBe(500);
    expect(admin.state.paymentWrites).toEqual([]);
    admin.state.orderRow.checkout_session_id = "cs_1";
    expect((await postEvent(checkoutEvent())).status).toBe(200);
    expect(fulfillCalls(admin)).toHaveLength(1);
  });

  it.each(["separate_charges_and_transfers", "destination_charge"])(
    "preserves %s without newer optional metadata", async (payoutModel) => {
      const admin = createAdmin("checkout");
      admin.state.orderRow.payout_model = payoutModel;
      mocks.getAdmin.mockReturnValue(admin);
      const event = checkoutEvent();
      delete (event as { account?: string }).account;
      delete event.data.object.metadata.teacherId;
      delete event.data.object.metadata.connectedAccountId;
      expect((await postEvent(event)).status).toBe(200);
      expect(fulfillCalls(admin)).toHaveLength(1);
    },
  );

  it.each([
    ["JPY", 100050, 1001],
    ["USD", 7000, 7000],
  ] as const)("uses the saved discounted price and Stripe units for %s", async (currency, saved, charged) => {
    const admin = createAdmin("checkout");
    Object.assign(admin.state.orderRow, { currency, amount_minor: saved, discount_minor: 3000 });
    mocks.getAdmin.mockReturnValue(admin);
    const event = checkoutEvent();
    event.data.object.currency = currency.toLowerCase();
    event.data.object.amount_total = charged;
    expect((await postEvent(event)).status).toBe(200);
    expect(admin.state.paymentWrites[0]).toMatchObject({ amount_minor: saved, currency });
    expect(fulfillCalls(admin)).toHaveLength(1);
  });

  it("uses the account saved on the order after the creator reconnects", async () => {
    const admin = createAdmin("checkout");
    admin.state.orderRow.teacher_stripe_connected_account_id = "acct_original";
    mocks.getAdmin.mockReturnValue(admin);
    const event = checkoutEvent();
    event.account = "acct_original";
    event.data.object.metadata.connectedAccountId = "acct_original";
    expect((await postEvent(event)).status).toBe(200);
    expect(fulfillCalls(admin)).toHaveLength(1);
    expect(mocks.paymentIntentRetrieve).toHaveBeenCalledWith(
      "pi_1", expect.anything(), { stripeAccount: "acct_original" },
    );
  });

  it.each<FailurePoint>([
    "payments.upsert",
    "orders.update",
    "fulfill_paid_course_access",
    "payout_ledger.insert",
  ])("returns 500 and leaves the event retryable when %s fails", async (failAt) => {
    const admin = createAdmin("checkout", failAt);
    mocks.getAdmin.mockReturnValue(admin);

    const response = await postEvent(checkoutEvent());

    expect(response.status).toBe(500);
    expect(admin.state.doneEvents).not.toContain("evt_checkout");
  });

  it("stamps the activation fee instead of routing it through course fulfilment", async () => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    mocks.paymentIntentRetrieve.mockResolvedValueOnce({
      status: "succeeded", amount: 2500, currency: "usd",
      metadata: { uid: "teacher_1", purpose: ACTIVATION_FEE_CHECKOUT_PURPOSE },
      latest_charge: {
        id: "ch_activation_1", payment_intent: "pi_activation_1", amount_captured: 2500, currency: "usd",
        paid: true, captured: true, refunded: false, disputed: false,
      },
    });

    const response = await postEvent(activationFeeEvent());

    // A 500 here means the session fell into handleCheckoutCompleted, which
    // throws on the missing order metadata and leaves Stripe retrying forever.
    expect(response.status).toBe(200);
    expect(admin.state.doneEvents).toContain("evt_activation");
    expect(admin.state.userUpdates).toHaveLength(1);
    expect(admin.state.userUpdates[0].activation_fee_paid_at).toEqual(
      expect.any(String),
    );
    expect(admin.state.rpcCalls).toContainEqual({
      name: "log_audit_event",
      args: expect.objectContaining({
        p_action: "STOREFRONT_ACTIVATION_FEE_PAID",
        p_target_id: "teacher_1",
        p_metadata: expect.objectContaining({ checkoutSessionId: "cs_activation_1" }),
      }),
    });
  });

  it("revokes the storefront when the activation fee is fully refunded", async () => {
    // "checkout" mode on purpose: there is no payments row for this charge, so
    // without the metadata branch the handler falls through and returns silently
    // — the creator keeps a storefront they were refunded for.
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);

    const response = await postEvent(activationRefundEvent());

    expect(response.status).toBe(200);
    expect(admin.state.userUpdates).toHaveLength(1);
    expect(admin.state.userUpdates[0].activation_fee_paid_at).toBeNull();
    expect(admin.state.rpcCalls).toContainEqual({
      name: "log_audit_event",
      args: expect.objectContaining({
        p_action: "STOREFRONT_ACTIVATION_FEE_REFUNDED",
        p_target_id: "teacher_1",
      }),
    });
  });

  it("keeps the storefront when the activation fee is only partially refunded", async () => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    const event = activationRefundEvent();
    (event.data.object as Record<string, unknown>).refunded = false;
    (event.data.object as Record<string, unknown>).amount_refunded = 500;

    const response = await postEvent(event);

    expect(response.status).toBe(200);
    expect(admin.state.userUpdates).toHaveLength(0);
  });

  it.each(["refunded", "lost"])("does not regrant activation from a delayed paid event after %s", async (outcome) => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    mocks.paymentIntentRetrieve.mockResolvedValueOnce({
      id: "pi_activation_1",
      status: "succeeded", amount: 2500, currency: "usd",
      metadata: { uid: "teacher_1", purpose: ACTIVATION_FEE_CHECKOUT_PURPOSE },
      latest_charge: {
        payment_intent: "pi_activation_1", amount_captured: 2500, currency: "usd",
        id: "ch_activation_1", paid: true, captured: true,
        refunded: outcome === "refunded", disputed: outcome === "lost",
      },
    });
    mocks.disputesList.mockResolvedValueOnce({ data: [{ status: "lost" }] });

    const response = await postEvent(activationFeeEvent());

    expect(response.status).toBe(200);
    expect(admin.state.userUpdates).toEqual([]);
  });

  it("retries activation fulfillment if the current payment cannot be verified", async () => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    mocks.paymentIntentRetrieve.mockRejectedValueOnce(new Error("Stripe temporarily unavailable"));

    const response = await postEvent(activationFeeEvent());

    expect(response.status).toBe(500);
    expect(admin.state.userUpdates).toEqual([]);
    expect(admin.state.doneEvents).not.toContain("evt_activation");
  });

  it("does not swallow a failed course subscription status write", async () => {
    const admin = createAdmin("checkout", "course_subscriptions.update");
    mocks.getAdmin.mockReturnValue(admin);

    const response = await postEvent(failedInvoiceEvent());

    expect(response.status).toBe(500);
    expect(mocks.subscriptionRetrieve).toHaveBeenCalledWith(
      "sub_1",
      undefined,
      { stripeAccount: "acct_teacher" },
    );
    expect(admin.state.doneEvents).not.toContain("evt_invoice_failed");
  });

  it("marks a plan subscription past due", async () => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    mocks.subscriptionRetrieve.mockResolvedValueOnce({ metadata: {} });

    const response = await postEvent(failedPlanInvoiceEvent());

    expect(response.status).toBe(200);
    expect(mocks.subscriptionRetrieve).toHaveBeenCalledWith(
      "sub_plan_1",
      undefined,
      undefined,
    );
    expect(admin.state.doneEvents).toContain("evt_plan_invoice_failed");
  });

  it.each([
    ["the first refusal", "past_due", 1, 1],
    ["a later retry of the same invoice", "past_due", 2, 0],
    ["a first payment refused at checkout", "incomplete", 1, 0],
  ])("warns the creator and operations about a refused plan charge only on the first refusal: %s", async (_label, status, attempt, expected) => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const send = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response("{}"));
    vi.stubGlobal("fetch", send);
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    mocks.subscriptionRetrieve.mockResolvedValueOnce({ id: "sub_plan_1", status, metadata: {} });
    const event = failedPlanInvoiceEvent();
    Object.assign(event.data.object, { attempt_count: attempt, amount_due: 8900, currency: "usd" });

    expect((await postEvent(event)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const mails = send.mock.calls.filter(([url]) => String(url).includes("resend.com"));
    expect(mails).toHaveLength(expected);
    const alerts = mocks.notifyOps.mock.calls.filter(([alert]) => alert.event === "stripe.plan.payment_failed");
    expect(alerts).toHaveLength(expected);
    if (expected) {
      const mail = JSON.parse(String(mails[0][1]?.body));
      expect(mail.text).toContain("We could not charge $89.00");
      expect(mail.text).toContain("keep selling for 7 days");
      expect(mail.text).toContain("/account/billing?tab=payment-methods");
      expect(new Headers(mails[0][1]?.headers).get("Idempotency-Key")).toBe("plan-payment-failed:in_plan_1");
    }
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  // Control for the test above: same setup, one input flipped.
  it("retries when the plan subscription row does not exist yet", async () => {
    const admin = createAdmin("checkout", undefined, true);
    mocks.getAdmin.mockReturnValue(admin);
    mocks.subscriptionRetrieve.mockResolvedValueOnce({ metadata: {} });

    const response = await postEvent(failedPlanInvoiceEvent());

    expect(response.status).toBe(500);
    expect(admin.state.doneEvents).not.toContain("evt_plan_invoice_failed");
    expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
      event: "stripe.webhook.failed",
      severity: "warn",
      context: { eventType: "invoice.payment_failed", eventId: "evt_plan_invoice_failed", attempts: 1 },
    }));
  });

  // Control for the retry above: a deleted subscription is terminal, so the
  // same missing row must NOT retry -- otherwise Stripe loops until it gives up.
  it("does not retry when Stripe already deleted the subscription", async () => {
    const admin = createAdmin("checkout", undefined, true);
    mocks.getAdmin.mockReturnValue(admin);
    mocks.subscriptionRetrieve.mockRejectedValueOnce(
      Object.assign(new Error("No such subscription"), {
        code: "resource_missing",
      }),
    );

    const response = await postEvent(failedPlanInvoiceEvent());

    expect(response.status).toBe(200);
    expect(admin.state.doneEvents).toContain("evt_plan_invoice_failed");
  });

  it("fulfils a paid course renewal on the connected account", async () => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    mocks.subscriptionRetrieve.mockResolvedValueOnce({
      metadata: {
        purpose: "course_subscription",
        courseId: "course_1",
        userId: "user_1",
        teacherId: "teacher_1",
      },
      items: { data: [{ current_period_end: 1_800_000_000 }] },
      customer: "cus_1",
      status: "active",
      cancel_at_period_end: false,
    });

    const response = await postEvent(paidInvoiceEvent());

    expect(response.status).toBe(200);
    expect(mocks.subscriptionRetrieve).toHaveBeenCalledWith(
      "sub_1",
      undefined,
      { stripeAccount: "acct_teacher" },
    );
    expect(admin.state.doneEvents).toContain("evt_invoice_paid");
  });

  // Full-Dashboard creators hold their own API keys: metadata on objects in a
  // connected account is creator-controlled and must not grant or revoke across accounts.
  it.each([
    ["another creator's account", "acct_other", "teacher_1"],
    ["a teacher who does not own the course", "acct_teacher", "teacher_2"],
  ])("never grants a course renewal paid on %s", async (_label, account, teacherId) => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    mocks.notifyOps.mockReset();
    mocks.subscriptionRetrieve.mockResolvedValueOnce({
      metadata: { purpose: "course_subscription", courseId: "course_1", userId: "user_1", teacherId },
      items: { data: [{ current_period_end: 1_800_000_000 }] }, customer: "cus_1", status: "active", cancel_at_period_end: false,
    });
    const response = await postEvent({ ...paidInvoiceEvent(), account });
    expect(response.status).toBe(200);
    expect(admin.state.rpcCalls.map((c: { name: string }) => c.name)).not.toContain("fulfill_paid_course_access");
    expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
      event: "stripe.course_subscription.foreign_account",
    }));
  });

  it("tells operations when a refund fails after the sale was closed", async () => {
    mocks.getAdmin.mockReturnValue(createAdmin("checkout"));
    mocks.notifyOps.mockReset();
    const response = await postEvent({
      id: "evt_refund_failed", type: "refund.failed", account: "acct_teacher",
      data: { object: { id: "re_1", payment_intent: "pi_1", metadata: { orderId: "order_1" }, failure_reason: "declined" } },
    });
    expect(response.status).toBe(200);
    expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
      event: "stripe.webhook.refund_failed",
      severity: "critical",
      throttleKey: "re_1",
      context: { refundId: "re_1", orderId: "order_1", paymentIntentId: "pi_1", connectedAccountId: "acct_teacher", reason: "declined" },
    }));
  });

  it("never records a course subscription forged on another creator's account", async () => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    mocks.notifyOps.mockReset();
    const forged = {
      id: "sub_forged", status: "active", customer: "cus_x", cancel_at_period_end: false,
      metadata: { purpose: "course_subscription", courseId: "course_1", userId: "user_1", teacherId: "teacher_1" },
      items: { data: [{ price: { recurring: { interval: "month" } }, current_period_end: 1_900_000_000 }] },
    };
    mocks.subscriptionRetrieve.mockResolvedValueOnce(forged);
    const response = await postEvent({
      id: "evt_forged_sub", type: "customer.subscription.created", account: "acct_other", data: { object: forged },
    });
    expect(response.status).toBe(200);
    // Reads our saved row (none), never writes one.
    expect(admin.from.mock.results
      .map((result) => result.value as unknown as { table: string; operation: string })
      .filter((query) => query.table === "course_subscriptions" && query.operation !== "select")).toEqual([]);
    expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
      event: "stripe.course_subscription.foreign_account",
    }));
  });

  it("ignores activation-fee metadata on a connected account (payment and refund)", async () => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    expect((await postEvent({ ...activationFeeEvent(), account: "acct_teacher" })).status).toBe(200);
    expect((await postEvent({ ...activationRefundEvent(), account: "acct_teacher" })).status).toBe(200);
    expect(admin.state.userUpdates).toHaveLength(0);
  });

  it("a purchase uses atomic fulfillment instead of a stale enrollment snapshot", async () => {
    const admin = createAdmin("checkout");
    admin.state.enrollmentRow = { status: "completed", source: "creator", creator_grant_id: "grant-1", progress_percent: 100 };
    mocks.getAdmin.mockReturnValue(admin);
    expect((await postEvent(checkoutEvent())).status).toBe(200);
    expect(admin.state.rpcCalls).toContainEqual({ name: "fulfill_paid_course_access", args: { p_user_id: "user_1", p_course_id: "course_1", p_source: "payment" } });
    expect(admin.from).not.toHaveBeenCalledWith("enrollments");
  });

  it("a paid invoice uses the same atomic fulfillment with its subscription", async () => {
    const admin = createAdmin("checkout");
    admin.state.enrollmentRow = { status: "active", source: "creator", creator_grant_id: "grant-1", progress_percent: 100 };
    mocks.getAdmin.mockReturnValue(admin);
    mocks.subscriptionRetrieve.mockResolvedValueOnce({
      metadata: { purpose: "course_subscription", courseId: "course_1", userId: "user_1", teacherId: "teacher_1" },
      items: { data: [{ current_period_end: 1_800_000_000 }] }, customer: "cus_1", status: "active", cancel_at_period_end: false,
    });
    expect((await postEvent(paidInvoiceEvent())).status).toBe(200);
    expect(admin.state.rpcCalls).toContainEqual({ name: "fulfill_paid_course_access", args: { p_user_id: "user_1", p_course_id: "course_1", p_source: "subscription", p_subscription_id: "sub_1" } });
    expect(admin.from).not.toHaveBeenCalledWith("enrollments");
  });

  it("syncs connected-account readiness from a Connect webhook", async () => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);

    const response = await postEvent({
      id: "evt_account_updated",
      type: "account.updated",
      account: "acct_teacher",
      data: {
        object: {
          id: "acct_teacher",
          object: "account",
          charges_enabled: true,
          payouts_enabled: true,
        },
      },
    });

    expect(response.status).toBe(200);
    expect(admin.state.userUpdates).toContainEqual(
      expect.objectContaining({
        stripe_connected_account_id: "acct_teacher",
        stripe_connect_status: "ready",
        stripe_connect_charges_enabled: true,
        stripe_connect_payouts_enabled: true,
      }),
    );
    // Control: a payload without a country must not null the stored one.
    expect(admin.state.userUpdates.some((update: Record<string, unknown>) =>
      "stripe_connect_country" in update)).toBe(false);
  });

  // Lazy backfill: accounts minted before the column existed get their country
  // the next time Stripe reports on them.
  it("records the connected account's payout country from account.updated", async () => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);

    const response = await postEvent({
      id: "evt_account_updated_country",
      type: "account.updated",
      account: "acct_teacher",
      data: {
        object: {
          id: "acct_teacher",
          object: "account",
          country: "gb",
          charges_enabled: false,
          payouts_enabled: false,
        },
      },
    });

    expect(response.status).toBe(200);
    expect(admin.state.userUpdates).toContainEqual(
      expect.objectContaining({
        stripe_connected_account_id: "acct_teacher",
        stripe_connect_country: "GB",
      }),
    );
  });

  it("records refunds without moving any money (direct-charge invariant)", async () => {
    // Under direct charges the platform holds nothing: Stripe debits the refund
    // straight from the teacher's balance. The webhook must therefore NEVER
    // call transfers.createReversal — if it ever does again, we are back to
    // being a custodian of other people's money.
    const admin = createAdmin("refund");
    mocks.getAdmin.mockReturnValue(admin);

    const responses = await Promise.all([
      postEvent(refundEvent("evt_refund_30", 3000)),
      postEvent(refundEvent("evt_refund_60", 6000)),
    ]);

    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(mocks.reversalCreate).not.toHaveBeenCalled();
    expect(
      admin.state.rpcCalls.filter(
        (call) => call.name === "claim_payout_transfer_reversal",
      ),
    ).toHaveLength(0);
  });

  function disputeClosedEvent(id: string, status: string) {
    return {
      id,
      type: "charge.dispute.closed",
      data: { object: { id: "dp_1", status, payment_intent: "pi_1" } },
    };
  }

  it.each(["disputed", "settled"])("cancels a course subscription after a lost chargeback (ledger %s)", async (status) => {
    const admin = createAdmin("refund");
    Object.assign(admin.state.ledger, { status, kind: "course_subscription", subscription_id: "sub_1" });
    mocks.getAdmin.mockReturnValue(admin);
    mocks.subscriptionRetrieve.mockResolvedValueOnce({ status: "active" });

    const response = await postEvent({
      ...disputeClosedEvent("evt_sub_dispute_lost", "lost"), account: "acct_teacher",
    });

    expect(response.status).toBe(200);
    expect(mocks.subscriptionCancel).toHaveBeenCalledWith("sub_1", {}, { stripeAccount: "acct_teacher" });
  });

  it("retries a lost subscription chargeback when cancellation fails", async () => {
    const admin = createAdmin("refund");
    Object.assign(admin.state.ledger, { status: "disputed", kind: "course_subscription", subscription_id: "sub_1" });
    mocks.getAdmin.mockReturnValue(admin);
    mocks.subscriptionCancel.mockRejectedValueOnce(new Error("Stripe temporarily unavailable"));

    const response = await postEvent({
      ...disputeClosedEvent("evt_sub_dispute_retry", "lost"), account: "acct_teacher",
    });

    expect(response.status).toBe(500);
    expect(admin.state.doneEvents).not.toContain("evt_sub_dispute_retry");
  });

  it("does not acknowledge a lost subscription chargeback with no subscription identity", async () => {
    const admin = createAdmin("refund");
    Object.assign(admin.state.ledger, { status: "disputed", kind: "course_subscription", subscription_id: null });
    mocks.getAdmin.mockReturnValue(admin);

    const response = await postEvent({
      ...disputeClosedEvent("evt_sub_dispute_missing", "lost"), account: "acct_teacher",
    });

    expect(response.status).toBe(500);
    expect(admin.state.doneEvents).not.toContain("evt_sub_dispute_missing");
  });

  // "disputed" is the normal path (dispute.created was processed first).
  // "released" is a missed dispute.created: nextLedgerStatusOnDispute returns
  // null there, so if the revoke sat behind that guard the buyer would keep a
  // course they were fully charged back for.
  it.each(["disputed", "released"])(
    "revokes the enrollment when a chargeback is lost (ledger %s)",
    async (ledgerStatus) => {
      const admin = createAdmin("refund");
      admin.state.ledger.status = ledgerStatus;
      mocks.getAdmin.mockReturnValue(admin);

      const response = await postEvent(
        disputeClosedEvent(`evt_dispute_lost_${ledgerStatus}`, "lost"),
      );

      expect(response.status).toBe(200);
      expect(admin.state.enrollmentUpdates).toContainEqual(
        expect.objectContaining({ id: "user_1__course_1", status: "refunded" }),
      );
    },
  );

  // The fee is a PLATFORM charge with no payout_ledger row, so before this the
  // handler bailed at the ledger lookup and a creator who charged back the $25
  // kept the storefront the fee is supposed to buy. Since the gate went live,
  // that stamp IS the access control.
  it("revokes the storefront when the activation fee chargeback is lost", async () => {
    const admin = createAdmin("checkout");
    mocks.getAdmin.mockReturnValue(admin);
    mocks.paymentIntentRetrieve.mockResolvedValue({
      metadata: { uid: "teacher_1", purpose: ACTIVATION_FEE_CHECKOUT_PURPOSE },
    });

    const response = await postEvent(
      disputeClosedEvent("evt_dispute_activation", "lost"),
    );

    expect(response.status).toBe(200);
    expect(admin.state.userUpdates).toHaveLength(1);
    expect(admin.state.userUpdates[0].activation_fee_paid_at).toBeNull();
    // Not the refund action: the audit trail has to say chargeback, or the
    // record everyone reads when the money is contested is wrong.
    expect(admin.state.rpcCalls).toContainEqual({
      name: "log_audit_event",
      args: expect.objectContaining({
        p_action: "STOREFRONT_ACTIVATION_FEE_CHARGEBACK",
        p_target_id: "teacher_1",
      }),
    });
  });

  it("does not look up the PaymentIntent for a connected-account dispute", async () => {
    // Course sales are direct charges, so their disputes always carry an
    // account. Only platform charges can be the fee — checking them all would
    // add a Stripe round trip to every course chargeback for nothing.
    const admin = createAdmin("refund");
    admin.state.ledger.status = "disputed";
    mocks.getAdmin.mockReturnValue(admin);

    const event = disputeClosedEvent("evt_dispute_connected", "lost");
    (event as Record<string, unknown>).account = "acct_teacher_1";

    const response = await postEvent(event);

    expect(response.status).toBe(200);
    expect(mocks.paymentIntentRetrieve).not.toHaveBeenCalled();
    expect(admin.state.enrollmentUpdates).toContainEqual(
      expect.objectContaining({ id: "user_1__course_1", status: "refunded" }),
    );
  });

  it("keeps the enrollment when the dispute is won", async () => {
    // Control: without this the test above would pass even if the handler
    // revoked on every closed dispute.
    const admin = createAdmin("refund");
    admin.state.ledger.status = "disputed";
    mocks.getAdmin.mockReturnValue(admin);

    const response = await postEvent(disputeClosedEvent("evt_dispute_won", "won"));

    expect(response.status).toBe(200);
    expect(admin.state.enrollmentUpdates).toEqual([]);
    expect(admin.state.ledger.status).toBe("settled");
  });

  describe("paid access that survived the end of payment", () => {
    function subscriptionEvent(id: string, status: string) {
      return {
        id,
        type: "customer.subscription.updated",
        account: "acct_teacher",
        data: {
          object: {
            id: "sub_1",
            status,
            customer: "cus_1",
            cancel_at_period_end: false,
            metadata: {
              purpose: "course_subscription",
              courseId: "course_1",
              userId: "user_1",
              teacherId: "teacher_1",
            },
            items: { data: [{ price: { recurring: { interval: "month" } }, current_period_end: 1900000000 }] },
          },
        },
      };
    }

    // The revocation was conditioned on `enrollmentStatus === "active"`, so every
    // enrollment in 'completed' escaped. And 'completed' is written by the LEARNER
    // THEMSELVES: `record_lesson_progress` does `case when v_progress >= 100 then
    // 'completed'` and is granted to `authenticated`. Since the policy
    // `course_lesson_content_select` accepts 'completed' the same as 'active', the
    // path was: subscribe for one month, mark every lesson as seen, cancel,
    // and keep the course forever.
    it("revokes the course of someone who cancels the subscription AFTER completing it", async () => {
      const admin = createAdmin("refund");
      admin.state.enrollmentRow = { status: "completed", progress_percent: 100, source: "subscription", subscription_id: "sub_1" };
      mocks.getAdmin.mockReturnValue(admin);

      const event = subscriptionEvent("evt_sub_done", "canceled");
      mocks.subscriptionRetrieve.mockResolvedValueOnce(event.data.object);
      const response = await postEvent(event);

      expect(response.status).toBe(200);
      expect(admin.state.enrollmentUpdates).toContainEqual(
        expect.objectContaining({ id: "user_1__course_1", status: "revoked" }),
      );
    });

    it("still revokes someone who cancels without having completed", async () => {
      const admin = createAdmin("refund");
      admin.state.enrollmentRow = { status: "active", progress_percent: 40, source: "subscription", subscription_id: "sub_1" };
      mocks.getAdmin.mockReturnValue(admin);

      const event = subscriptionEvent("evt_sub_active", "canceled");
      mocks.subscriptionRetrieve.mockResolvedValueOnce(event.data.object);
      const response = await postEvent(event);

      expect(response.status).toBe(200);
      expect(admin.state.enrollmentUpdates).toContainEqual(
        expect.objectContaining({ id: "user_1__course_1", status: "revoked" }),
      );
    });

    // Control: a live subscription must not revoke anything.
    it("does not touch the enrollment while the subscription is active", async () => {
      const admin = createAdmin("refund");
      admin.state.enrollmentRow = { status: "completed", progress_percent: 100, source: "subscription", subscription_id: "sub_1" };
      mocks.getAdmin.mockReturnValue(admin);

      const event = subscriptionEvent("evt_sub_live", "active");
      mocks.subscriptionRetrieve.mockResolvedValueOnce(event.data.object);
      const response = await postEvent(event);

      expect(response.status).toBe(200);
      expect(admin.state.enrollmentUpdates).toEqual([]);
    });

    // Someone who resubscribes must not lose the completion they already had.
    it("restores as 'completed' someone who had already finished", async () => {
      const admin = createAdmin("refund");
      admin.state.enrollmentRow = { status: "revoked", progress_percent: 100, source: "subscription", subscription_id: "sub_1" };
      mocks.getAdmin.mockReturnValue(admin);

      const event = subscriptionEvent("evt_sub_back", "active");
      mocks.subscriptionRetrieve.mockResolvedValueOnce(event.data.object);
      const response = await postEvent(event);

      expect(response.status).toBe(200);
      expect(admin.state.enrollmentUpdates).toContainEqual(
        expect.objectContaining({ id: "user_1__course_1", status: "completed" }),
      );
    });

    it.each([
      ["creator", null, "active", "incomplete_expired"],
      ["creator", null, "revoked", "active"],
      ["subscription", "sub_other", "active", "canceled"],
      ["subscription", "sub_other", "revoked", "active"],
    ])("does not change %s / %s access (%s) for a foreign lifecycle %s", async (source, subscriptionId, status, eventStatus) => {
      const admin = createAdmin("refund");
      admin.state.enrollmentRow = { status, source, subscription_id: subscriptionId, progress_percent: 100 };
      mocks.getAdmin.mockReturnValue(admin);
      expect((await postEvent(subscriptionEvent("evt_foreign_sub", eventStatus as string))).status).toBe(200);
      expect(admin.state.enrollmentUpdates).toEqual([]);
    });

    it("does not restore canceled access when an older active snapshot arrives later", async () => {
      const admin = createAdmin("refund");
      admin.state.enrollmentRow = { status: "active", progress_percent: 40, source: "subscription", subscription_id: "sub_1" };
      mocks.getAdmin.mockReturnValue(admin);
      const canceled = subscriptionEvent("evt_sub_canceled", "canceled");
      mocks.subscriptionRetrieve.mockResolvedValue(canceled.data.object);

      expect((await postEvent(canceled)).status).toBe(200);
      expect((await postEvent(subscriptionEvent("evt_sub_stale", "active"))).status).toBe(200);

      expect(admin.state.enrollmentRow.status).toBe("revoked");
      expect(mocks.subscriptionRetrieve).toHaveBeenCalledWith("sub_1", undefined, { stripeAccount: "acct_teacher" });
    });

    it("does not restore a paid plan from an outdated active snapshot", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      const current = {
        id: "sub_plan_1", status: "canceled", customer: "cus_plan_1",
        metadata: { uid: "user_1" }, cancel_at_period_end: false,
        items: { data: [{ price: { id: planById("pro").stripePriceIds!.monthlyId } }] },
      };
      mocks.subscriptionRetrieve.mockResolvedValue(current);

      const response = await postEvent({
        id: "evt_plan_stale", type: "customer.subscription.updated",
        data: { object: { ...current, status: "active" } },
      });

      expect(response.status).toBe(200);
      expect(admin.state.userUpdates.at(-1)?.current_plan_id).toBe("free");
      expect(mocks.subscriptionRetrieve).toHaveBeenCalledWith("sub_plan_1", undefined, undefined);
    });

    it("retries lifecycle sync instead of trusting a snapshot when Stripe is unavailable", async () => {
      const admin = createAdmin("refund");
      admin.state.enrollmentRow = { status: "revoked", progress_percent: 40, source: "subscription", subscription_id: "sub_1" };
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockRejectedValueOnce(new Error("Stripe temporarily unavailable"));

      const response = await postEvent(subscriptionEvent("evt_sub_retry", "active"));

      expect(response.status).toBe(500);
      expect(admin.state.enrollmentRow.status).toBe("revoked");
      expect(admin.state.doneEvents).not.toContain("evt_sub_retry");
    });

    it("checks a paid plan invoice for a cancelled plan, never one of a teacher's account", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue({ id: "sub_1", status: "canceled", metadata: { uid: "user_1", planId: "pro" } });
      const planInvoice = { ...paidInvoiceEvent(), account: undefined };

      mocks.refundCancelledPlan.mockRejectedValueOnce(new Error("Stripe unavailable"));
      expect((await postEvent(planInvoice)).status).toBe(500);
      expect(admin.state.doneEvents).not.toContain("evt_invoice_paid");

      expect((await postEvent(planInvoice)).status).toBe(200);
      expect(mocks.refundCancelledPlan).toHaveBeenCalledTimes(2);
      expect(mocks.refundCancelledPlan).toHaveBeenLastCalledWith(admin, expect.objectContaining({ id: "in_paid_1" }));

      await postEvent({ ...paidInvoiceEvent(), id: "evt_teacher_invoice" });
      expect(mocks.refundCancelledPlan).toHaveBeenCalledTimes(2);
    });

    it.each(["canceled", "unpaid", "paused", "incomplete_expired"])("does not grant a delayed paid invoice when the subscription is now %s", async (status) => {
      const admin = createAdmin("checkout");
      admin.state.enrollmentRow = { status: "revoked", progress_percent: 40, source: "subscription", subscription_id: "sub_1" };
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(subscriptionEvent("evt_current", status).data.object);

      const response = await postEvent(paidInvoiceEvent());

      expect(response.status).toBe(200);
      // The RPC is the only writer now: its absence is what proves the guard.
      expect(fulfillCalls(admin)).toEqual([]);
      expect(admin.state.enrollmentRow.status).toBe("revoked");
      expect(admin.state.enrollmentInserts).toEqual([]);
      expect(admin.state.doneEvents).toContain("evt_invoice_paid");
    });

    // Control: without this, dropping the RPC call entirely would pass above.
    it.each(["active", "trialing"])("grants a delayed paid invoice through the RPC when the subscription is %s", async (status) => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(subscriptionEvent("evt_current", status).data.object);

      expect((await postEvent(paidInvoiceEvent())).status).toBe(200);
      expect(admin.state.rpcCalls).toContainEqual({ name: "fulfill_paid_course_access", args: { p_user_id: "user_1", p_course_id: "course_1", p_source: "subscription", p_subscription_id: "sub_1" } });
      expect(admin.state.enrollmentInserts).toEqual([]);
    });

    // A ONE-TIME purchase falls into the subscription branch while the `payments` row
    // does not exist yet, and never has kind 'course_subscription': the silent `return`
    // returned 200, Stripe never resent, nothing was saved, and the
    // fulfillment went on delivering the course to someone who had just been refunded.
    it("does not swallow a refund that arrives before the payment row", async () => {
      const admin = createAdmin("refund");
      admin.state.paymentRowMissing = true;
      admin.state.ledger.kind = "course_one_time";
      mocks.getAdmin.mockReturnValue(admin);

      const event = refundEvent("evt_refund_early", 10000) as unknown as {
        data: { object: Record<string, unknown> };
      };
      event.data.object.refunded = true;
      event.data.object.metadata = { orderId: "order_1", courseId: "course_1" };

      const response = await postEvent(
        event as unknown as Record<string, unknown>,
      );

      // Non-200: Stripe resends after the fulfillment finishes, instead of the
      // refund being lost forever.
      expect(response.status).not.toBe(200);
    });
  });

  describe("subscription refunds before local sale records", () => {
    const metadata = {
      purpose: "course_subscription", courseId: "course_1", userId: "user_1",
      teacherId: "teacher_1", connectedAccountId: "acct_untrusted_metadata",
    };
    const invoice = {
      id: "in_paid_1",
      parent: { subscription_details: { subscription: "sub_1", metadata } },
    };
    const subscription = {
      id: "sub_1", metadata, status: "active", customer: "cus_1",
      items: { data: [{ current_period_end: 1_800_000_000 }] },
      cancel_at_period_end: false,
    };

    function listedInvoices(...invoices: unknown[]) {
      mocks.invoicePaymentsList.mockImplementation(async function* () {
        for (const item of invoices) yield { invoice: item };
      });
    }

    function earlyRefund(full = true) {
      const event = refundEvent("evt_early_subscription_refund", full ? 10000 : 3000);
      return {
        ...event, account: "acct_teacher",
        data: { object: { ...event.data.object, payment_intent: "pi_paid_1", refunded: full } },
      };
    }

    beforeEach(() => {
      mocks.subscriptionRetrieve.mockResolvedValue(subscription);
      listedInvoices(invoice);
    });

    function emptySale() {
      const admin = createAdmin("checkout");
      admin.state.saleRows = { orders: [], payments: [], payout_ledger: [] };
      mocks.getAdmin.mockReturnValue(admin);
      return admin;
    }

    it.each([true, false])("retries an early refund (full=%s), then records it after the invoice and ignores duplicates", async (full) => {
      const admin = emptySale();
      const refund = earlyRefund(full);
      expect((await postEvent(refund)).status).toBe(500);
      expect(admin.state.doneEvents).not.toContain(refund.id);
      expect(admin.state.saleRows?.payments).toEqual([]);
      expect(fulfillCalls(admin)).toHaveLength(0);

      expect((await postEvent(paidInvoiceEvent())).status).toBe(200);
      expect(admin.state.saleRows?.payments).toEqual([
        expect.objectContaining({ id: "pi_paid_1", order_id: "in_paid_1", status: "succeeded" }),
      ]);
      expect(admin.state.enrollmentRow?.status).toBe("active");
      expect((await postEvent(refund)).status).toBe(200);
      const status = full ? "refunded" : "partially_refunded";
      for (const table of ["orders", "payments"]) {
        expect(admin.state.saleRows?.[table]).toEqual([
          expect.objectContaining({ status, refunded_amount_minor: full ? 10000 : 3000 }),
        ]);
      }
      expect(admin.state.saleRows?.payout_ledger).toEqual([
        expect.objectContaining({
          id: "in_paid_1", kind: "course_subscription", subscription_id: "sub_1",
          refunded_amount_minor: full ? 10000 : 3000,
        }),
      ]);
      expect(mocks.subscriptionCancel).toHaveBeenCalledTimes(full ? 1 : 0);
      if (full) {
        expect(mocks.subscriptionCancel).toHaveBeenCalledWith(
          "sub_1", {}, { stripeAccount: "acct_teacher" },
        );
      }
      expect(admin.state.doneEvents).toContain(refund.id);
      const writes = admin.state.orderWrites.length;
      expect(await (await postEvent(refund)).json()).toMatchObject({ duplicate: true });
      expect(admin.state.orderWrites).toHaveLength(writes);
      expect(mocks.subscriptionCancel).toHaveBeenCalledTimes(full ? 1 : 0);
      expect(mocks.invoicePaymentsList).toHaveBeenCalledTimes(1);
      expect(mocks.invoicePaymentsList).toHaveBeenCalledWith(
        { payment: { type: "payment_intent", payment_intent: "pi_paid_1" }, expand: ["data.invoice"] },
        { stripeAccount: "acct_teacher" },
      );
      if (full) {
        const canceled = { ...subscription, status: "canceled" };
        mocks.subscriptionRetrieve.mockResolvedValue(canceled);
        expect((await postEvent({
          id: "evt_refund_cancellation", type: "customer.subscription.deleted", account: "acct_teacher",
          data: { object: canceled },
        })).status).toBe(200);
        expect(admin.state.enrollmentRow?.status).toBe("revoked");
      } else {
        expect(admin.state.enrollmentRow?.status).toBe("active");
      }
    });

    it.each([
      ["unknown payment", []],
      ["standalone invoice", [{ id: "in_manual", parent: null }]],
      ["platform plan", [{ ...invoice, parent: { subscription_details: { subscription: "sub_plan", metadata: { purpose: "plan_subscription" } } } }]],
      ["empty snapshot", [{ ...invoice, parent: { subscription_details: { subscription: "sub_1", metadata: {} } } }]],
    ])("ignores %s without treating current subscription metadata as authority", async (_name, invoices) => {
      const admin = emptySale();
      listedInvoices(...invoices as unknown[]);
      expect((await postEvent(earlyRefund())).status).toBe(200);
      expect(admin.state.doneEvents).toContain("evt_early_subscription_refund");
      expect(admin.state.saleRows).toEqual({ orders: [], payments: [], payout_ledger: [] });
      expect(mocks.subscriptionCancel).not.toHaveBeenCalled();
      expect(mocks.subscriptionRetrieve).not.toHaveBeenCalled();
    });

    it("finds a course after an unrelated invoice and uses the event account for fallback reads", async () => {
      const admin = emptySale();
      listedInvoices({ id: "in_manual", parent: null }, "in_paid_1");
      mocks.invoiceRetrieve.mockResolvedValue({
        id: "in_paid_1", parent: { subscription_details: { subscription: "sub_1", metadata: null } },
      });
      expect((await postEvent(earlyRefund())).status).toBe(500);
      expect(mocks.invoiceRetrieve).toHaveBeenCalledWith("in_paid_1", undefined, { stripeAccount: "acct_teacher" });
      expect(mocks.subscriptionRetrieve).toHaveBeenCalledWith("sub_1", undefined, { stripeAccount: "acct_teacher" });
      expect(admin.state.doneEvents).not.toContain("evt_early_subscription_refund");
    });

    it("recognizes a legacy platform course without changing account from metadata", async () => {
      emptySale();
      expect((await postEvent({ ...earlyRefund(), account: undefined })).status).toBe(500);
      expect(mocks.invoicePaymentsList).toHaveBeenCalledWith(expect.any(Object), undefined);
      expect(mocks.subscriptionRetrieve).not.toHaveBeenCalled();
    });

    it("ignores a legacy non-course subscription after reading it in the event account", async () => {
      const admin = emptySale();
      listedInvoices({ id: "in_plan", subscription: "sub_plan" });
      mocks.subscriptionRetrieve.mockResolvedValue({ metadata: { uid: "user_1" } });
      expect((await postEvent(earlyRefund())).status).toBe(200);
      expect(mocks.subscriptionRetrieve).toHaveBeenCalledWith("sub_plan", undefined, { stripeAccount: "acct_teacher" });
      expect(admin.state.orderWrites).toEqual([]);
      expect(mocks.subscriptionCancel).not.toHaveBeenCalled();
    });

    it("does not acknowledge a known course with incomplete invoice metadata", async () => {
      const admin = emptySale();
      listedInvoices({
        ...invoice, parent: { subscription_details: {
          subscription: "sub_1", metadata: { ...metadata, teacherId: "" },
        } },
      });
      expect((await postEvent(earlyRefund())).status).toBe(500);
      expect(admin.state.doneEvents).not.toContain("evt_early_subscription_refund");
      expect(mocks.subscriptionRetrieve).not.toHaveBeenCalled();
      expect(mocks.subscriptionCancel).not.toHaveBeenCalled();
    });

    it("does not discard a refund when its invoice was deleted", async () => {
      const admin = emptySale();
      listedInvoices({ id: "in_deleted", deleted: true });
      expect((await postEvent(earlyRefund())).status).toBe(500);
      expect(admin.state.doneEvents).not.toContain("evt_early_subscription_refund");
      expect(mocks.subscriptionRetrieve).not.toHaveBeenCalled();
      expect(mocks.subscriptionCancel).not.toHaveBeenCalled();
    });

    it.each(["list", "invoice", "subscription"])("keeps the event retryable after a %s API failure", async (failure) => {
      const admin = emptySale();
      if (failure === "list") {
        mocks.invoicePaymentsList.mockImplementationOnce(async function* () { throw new Error("Stripe unavailable"); });
      } else {
        listedInvoices("in_paid_1");
        if (failure === "invoice") mocks.invoiceRetrieve.mockRejectedValueOnce(new Error("Stripe timeout"));
        else {
          mocks.invoiceRetrieve.mockResolvedValue({ id: "in_paid_1", subscription: "sub_1" });
          mocks.subscriptionRetrieve.mockRejectedValueOnce(new Error("Stripe rate limited"));
        }
      }
      expect((await postEvent(earlyRefund())).status).toBe(500);
      expect(admin.state.doneEvents).not.toContain("evt_early_subscription_refund");
      expect(admin.state.saleRows?.payments).toEqual([]);
      listedInvoices(invoice);
      expect((await postEvent(paidInvoiceEvent())).status).toBe(200);
      expect((await postEvent(earlyRefund())).status).toBe(200);
      expect(admin.state.doneEvents).toContain("evt_early_subscription_refund");
    });
  });

  // Anyone who closed the tab after paying was left with only the Stripe receipt: no
  // course link, no idea how to get in. The webhook now sends ONE email.
  describe("access email after a paid sale", () => {
    const courseUrl = "https://www.skillsetmind.com/learn/courses/course_1";
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    // Resend's HTTP API is the boundary: everything up to the request is real.
    const resend = vi.fn<typeof fetch>();
    const lostEmailAlert = expect.objectContaining({
      event: "stripe.webhook.access_email_failed",
      context: { courseId: "course_1", userId: "user_1" },
    });

    function sentEmails() {
      return resend.mock.calls.map(([url, init]) => ({
        url: String(url),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)) as {
          from: string; to: string[]; subject: string; html: string; text: string;
        },
      }));
    }

    const emailsTo = (address: string) => sentEmails().filter((email) => email.body.to.includes(address));
    const buyerEmails = () => emailsTo("buyer@example.test");
    const creatorEmails = () => emailsTo("creator@example.test");

    function subscription(metadata: Record<string, string> = {}) {
      return {
        metadata: { purpose: "course_subscription", courseId: "course_1", userId: "user_1", teacherId: "teacher_1", ...metadata },
        items: { data: [{ current_period_end: 1_800_000_000 }] },
        customer: "cus_1",
        status: "active",
        cancel_at_period_end: false,
      };
    }

    function firstInvoiceEvent() {
      const event = paidInvoiceEvent();
      Object.assign(event.data.object, { billing_reason: "subscription_create" });
      return event;
    }

    beforeEach(() => {
      // Empty falls back to SITE_URL, the canonical www origin.
      vi.stubEnv("SKILLSET_APP_URL", "");
      vi.stubEnv("RESEND_API_KEY", "re_fixture");
      vi.stubEnv("GUEST_CHECKOUT_COOKIE_SECRET", "cookie-secret");
      resend.mockReset().mockImplementation(async () => new Response('{"id":"email_1"}', { status: 200 }));
      vi.stubGlobal("fetch", resend);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("sends one purchase email keyed by the ledger id, with the course and the account", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(checkoutEvent())).status).toBe(200);

      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      const [email] = buyerEmails();
      expect(email.url).toBe("https://api.resend.com/emails");
      expect(email.headers.get("Idempotency-Key")).toBe("order_1");
      expect(email.body).toMatchObject({
        from: "SkillsetMind <no-reply@skillsetmind.com>",
        to: ["buyer@example.test"],
        subject: "Your course is ready: Course",
      });
      expect(email.body.html).toContain(`href="${courseUrl}"`);
      expect(email.body.text).toContain(courseUrl);
      expect(email.body.text).toContain("Sign in with buyer@example.test");
      expect(email.body.text).toContain("support@skillsetmind.com");
      expect(email.body.text).not.toMatch(/withdrawal|renews/i);
      expect(admin.auth.admin.getUserById).toHaveBeenCalledWith("user_1");
    });

    it("confirms the immediate-access consent recorded on the session, and stays silent without it", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      const event = checkoutEvent();
      const session = event.data.object as unknown as { metadata: Record<string, string> };
      session.metadata = { ...session.metadata, withdrawalConsent: "accepted", withdrawalConsentCountry: "DE" };

      expect((await postEvent(event)).status).toBe(200);

      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      expect(buyerEmails()[0].body.text).toContain(
        "acknowledged that you lose your 14-day right of withdrawal once access starts.",
      );
    });

    it("writes in Spanish when the buyer checked out in Spanish", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      const event = checkoutEvent();
      Object.assign(event.data.object, { locale: "es" });

      expect((await postEvent(event)).status).toBe(200);

      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      const [email] = buyerEmails();
      expect(email.body.subject).toBe("Tu curso está listo: Course");
      expect(email.body.text).toContain("Inicia sesión con buyer@example.test");
    });

    it("sends nothing on a redelivery of the same event", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      const event = checkoutEvent();

      expect((await postEvent(event)).status).toBe(200);
      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      expect((await postEvent(event)).status).toBe(200);

      await flush();
      expect(buyerEmails()).toHaveLength(1);
      expect(fulfillCalls(admin)).toHaveLength(1);
    });

    it.each([
      ["a Resend 4xx", async () => new Response("{}", { status: 422 }), 1],
      ["a Resend 5xx", async () => new Response("{}", { status: 503 }), 2],
      ["a network error", async (): Promise<Response> => { throw new TypeError("fetch failed"); }, 2],
    ])("keeps the enrollment, answers 2xx and alerts with the ids on %s", async (_label, answer, tries) => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      resend.mockImplementation(answer);

      const response = await postEvent(checkoutEvent());

      expect(response.status).toBe(200);
      expect(fulfillCalls(admin)).toHaveLength(1);
      expect(admin.state.doneEvents).toContain("evt_checkout");
      await vi.waitFor(() => expect(mocks.notifyOps).toHaveBeenCalledWith(lostEmailAlert));
      // A second try for anything but a refusal, with the same key.
      expect(buyerEmails()).toHaveLength(tries);
    });

    it("gets a guest buyer in when the first try fails and the second does not", async () => {
      const admin = createAdmin("checkout");
      admin.state.guestBuyer = true;
      mocks.getAdmin.mockReturnValue(admin);
      // Only the buyer's first try fails: the creator's e-mail goes out alongside it.
      let failed = false;
      resend.mockImplementation(async (_url: unknown, init?: RequestInit) => {
        const toBuyer = String(init?.body).includes("buyer@example.test");
        if (!toBuyer || failed) return new Response("{}");
        failed = true;
        return new Response("{}", { status: 503 });
      });

      expect((await postEvent(checkoutEvent())).status).toBe(200);

      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(2));
      expect(buyerEmails()[1].body).toEqual(buyerEmails()[0].body);
      expect(mocks.notifyOps).not.toHaveBeenCalledWith(lostEmailAlert);
    });

    it("alerts when a guest buyer pays and there is no Resend key", async () => {
      vi.stubEnv("RESEND_API_KEY", "");
      const admin = createAdmin("checkout");
      admin.state.guestBuyer = true;
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(checkoutEvent())).status).toBe(200);

      await vi.waitFor(() => expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
        event: "stripe.webhook.guest_sign_in_link_failed",
        context: { courseId: "course_1", userId: "user_1", result: "email_provider_not_configured" },
      })));
    });

    it("puts the sign-in link inside the one access e-mail of a guest checkout buyer, after fulfilment", async () => {
      const admin = createAdmin("checkout");
      admin.state.guestBuyer = true;
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(checkoutEvent())).status).toBe(200);

      await vi.waitFor(() => expect(admin.auth.admin.generateLink).toHaveBeenCalledTimes(1));
      expect(admin.auth.admin.generateLink).toHaveBeenCalledWith({ type: "magiclink", email: "buyer@example.test" });
      expect(fulfillCalls(admin)).toHaveLength(1);
      // One e-mail, and its button is the way in: no "sign in with" for a
      // buyer who never made a password.
      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      const { subject, text, html } = buyerEmails()[0].body;
      expect(subject).toBe("Your course is ready: Course");
      expect(text).toContain("Open your course: https://www.skillsetmind.com/auth/confirm?token_hash=hash-1&type=email&next=%2Flearn%2Fcourses%2Fcourse_1&pass=");
      expect(text).toContain("https://www.skillsetmind.com/checkout/access/open?pass=");
      expect(text).not.toContain("Sign in with");
      expect(html).toContain("token_hash=hash-1&amp;type=email");
    });

    it("sends the sign-in link once to a guest checkout buyer whose e-mail is already confirmed", async () => {
      const admin = createAdmin("checkout");
      admin.state.guestBuyer = true;
      admin.state.guestBuyerConfirmed = true;
      mocks.getAdmin.mockReturnValue(admin);
      const event = checkoutEvent();

      expect((await postEvent(event)).status).toBe(200);
      await vi.waitFor(() => expect(admin.auth.admin.generateLink).toHaveBeenCalledTimes(1));
      // A redelivery of the same sale sends nothing more.
      expect((await postEvent(event)).status).toBe(200);
      await flush();

      expect(admin.auth.admin.generateLink).toHaveBeenCalledTimes(1);
      expect(fulfillCalls(admin)).toHaveLength(1);
    });

    it("keeps the enrollment and answers 2xx when the guest sign-in link fails", async () => {
      const admin = createAdmin("checkout");
      admin.state.guestBuyer = true;
      admin.state.signInLinkFails = true;
      mocks.getAdmin.mockReturnValue(admin);

      const response = await postEvent(checkoutEvent());

      expect(response.status).toBe(200);
      expect(fulfillCalls(admin)).toHaveLength(1);
      expect(admin.state.doneEvents).toContain("evt_checkout");
      await vi.waitFor(() => expect(admin.auth.admin.generateLink).toHaveBeenCalledTimes(1));
      // The e-mail still goes out, and leads to the page that sends a new link.
      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      expect(buyerEmails()[0].body.text).toContain("Get your access link: https://www.skillsetmind.com/checkout/access/open?pass=");
      expect(buyerEmails()[0].body.text).not.toContain("token_hash");
      await vi.waitFor(() => expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
        event: "stripe.webhook.guest_sign_in_link_failed",
        context: { courseId: "course_1", userId: "user_1", result: "failed" },
      })));
      expect(JSON.stringify(mocks.notifyOps.mock.calls)).not.toContain("buyer@example.test");
    });

    it("sends no sign-in link over the shared Auth e-mail ceiling, and keeps the enrollment", async () => {
      const admin = createAdmin("checkout");
      admin.state.guestBuyer = true;
      admin.state.authEmailLimited = true;
      mocks.getAdmin.mockReturnValue(admin);

      const response = await postEvent(checkoutEvent());

      expect(response.status).toBe(200);
      expect(fulfillCalls(admin)).toHaveLength(1);
      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      await vi.waitFor(() => expect(admin.state.rpcCalls.some((call) => call.args.p_key === "guest_auth_email_global")).toBe(true));
      expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
    });

    function guestCheckoutEvent() {
      const event = checkoutEvent();
      const session = event.data.object as unknown as { metadata: Record<string, string> };
      session.metadata = { ...session.metadata, checkout_origin: "guest" };
      return event;
    }

    it("after a guest checkout sale, replaces an unconfirmed account's password, marks it, then sends the link", async () => {
      const admin = createAdmin("checkout");
      admin.state.buyerUnconfirmed = true;
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(guestCheckoutEvent())).status).toBe(200);

      await vi.waitFor(() => expect(admin.auth.admin.generateLink).toHaveBeenCalledTimes(1));
      expect(admin.auth.admin.updateUserById).toHaveBeenCalledTimes(1);
      const [uid, attributes] = admin.auth.admin.updateUserById.mock.calls[0];
      expect(uid).toBe("user_1");
      expect(String(attributes.password)).toMatch(/^[A-Za-z0-9_-]{43}aA1!$/);
      expect(attributes.app_metadata).toEqual({ guest_password_reset_at: expect.any(String) });
      // The password goes first, the link after it.
      expect(admin.auth.admin.updateUserById.mock.invocationCallOrder[0])
        .toBeLessThan(admin.auth.admin.generateLink.mock.invocationCallOrder[0]);
      expect(fulfillCalls(admin)).toHaveLength(1);
    });

    it("sends no link and alerts with ids, but keeps the enrollment, when that password cannot be replaced", async () => {
      const admin = createAdmin("checkout");
      admin.state.buyerUnconfirmed = true;
      admin.state.passwordReplaceFails = true;
      mocks.getAdmin.mockReturnValue(admin);

      const response = await postEvent(guestCheckoutEvent());

      expect(response.status).toBe(200);
      expect(fulfillCalls(admin)).toHaveLength(1);
      await vi.waitFor(() => expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
        event: "stripe.webhook.guest_sign_in_link_failed",
        context: { courseId: "course_1", userId: "user_1", result: "password_not_replaced" },
      })));
      expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
      expect(JSON.stringify(mocks.notifyOps.mock.calls)).not.toContain("buyer@example.test");
    });

    it.each([
      ["a confirmed account", {}],
      ["a guest checkout account (link only)", { guestBuyer: true }],
    ])("never replaces the password of %s", async (_label, flags) => {
      const admin = createAdmin("checkout");
      Object.assign(admin.state, flags);
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(guestCheckoutEvent())).status).toBe(200);

      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      await flush();
      expect(admin.auth.admin.updateUserById).not.toHaveBeenCalled();
    });

    it("on a guest checkout subscription's first invoice, replaces the password and sends the link; a renewal does neither", async () => {
      const admin = createAdmin("checkout");
      admin.state.buyerUnconfirmed = true;
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(subscription({ checkout_origin: "guest" }));

      expect((await postEvent(firstInvoiceEvent())).status).toBe(200);
      await vi.waitFor(() => expect(admin.auth.admin.generateLink).toHaveBeenCalledTimes(1));
      expect(admin.auth.admin.updateUserById).toHaveBeenCalledTimes(1);
      expect(admin.auth.admin.updateUserById.mock.invocationCallOrder[0])
        .toBeLessThan(admin.auth.admin.generateLink.mock.invocationCallOrder[0]);

      const renewal = paidInvoiceEvent();
      renewal.id = "evt_invoice_renewal_guest";
      Object.assign(renewal.data.object, { id: "in_paid_3", payment_intent: "pi_paid_3", billing_reason: "subscription_cycle" });
      expect((await postEvent(renewal)).status).toBe(200);
      await flush();

      expect(admin.auth.admin.updateUserById).toHaveBeenCalledTimes(1);
      expect(admin.auth.admin.generateLink).toHaveBeenCalledTimes(1);
    });

    it("leaves an unconfirmed account alone when the sale did not come through guest checkout", async () => {
      const admin = createAdmin("checkout");
      admin.state.buyerUnconfirmed = true;
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(checkoutEvent())).status).toBe(200);

      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      await flush();
      expect(admin.auth.admin.updateUserById).not.toHaveBeenCalled();
      expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
    });

    it("sends no sign-in link to a regular account", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(checkoutEvent())).status).toBe(200);

      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      await flush();
      expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
    });

    it("skips without a Resend key: no request, no throw, one warning per email", async () => {
      vi.stubEnv("RESEND_API_KEY", "");
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(checkoutEvent())).status).toBe(200);

      // One per skipped email: the buyer's and the creator's.
      await vi.waitFor(() => expect(console.warn).toHaveBeenCalledTimes(2));
      expect(resend).not.toHaveBeenCalled();
      expect(mocks.notifyOps).not.toHaveBeenCalled();
    });

    it("sends nothing when the sale is refunded", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      expect((await postEvent(checkoutEvent())).status).toBe(200);
      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));

      admin.state.mode = "refund";
      expect((await postEvent(refundEvent("evt_refund_access", 10000))).status).toBe(200);

      await flush();
      expect(buyerEmails()).toHaveLength(1);
    });

    it("confirms the renewal price, interval and how to cancel in the first invoice's email", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue({
        ...subscription(),
        items: { data: [{ current_period_end: 1_800_000_000, price: { unit_amount: 2900, recurring: { interval: "month" } } }] },
      });

      expect((await postEvent(firstInvoiceEvent())).status).toBe(200);
      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      const [email] = buyerEmails();
      expect(email.body.text).toContain("It renews automatically at $29.00 every month until you cancel.");
      expect(email.body.text).toContain('choose "Cancel subscription" under Subscription');
      expect(email.body.html).toContain("It renews automatically at $29.00 every month until you cancel.");
    });

    it("sends on a subscription's first invoice, not on its renewals", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(subscription({ locale: "es" }));

      expect((await postEvent(firstInvoiceEvent())).status).toBe(200);
      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      const [email] = buyerEmails();
      expect(email.headers.get("Idempotency-Key")).toBe("in_paid_1");
      expect(email.body.to).toEqual(["buyer@example.test"]);
      expect(email.body.subject).toBe("Tu curso está listo: Course");

      const renewal = paidInvoiceEvent();
      renewal.id = "evt_invoice_renewal";
      Object.assign(renewal.data.object, { id: "in_paid_2", payment_intent: "pi_paid_2", billing_reason: "subscription_cycle" });
      expect((await postEvent(renewal)).status).toBe(200);

      await flush();
      expect(buyerEmails()).toHaveLength(1);
    });

    it("alerts with the ids when a first invoice's enrollment fails after its gate row", async () => {
      const admin = createAdmin("checkout", "fulfill_paid_course_access");
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(subscription());

      expect((await postEvent(firstInvoiceEvent())).status).toBe(500);

      expect(mocks.notifyOps).toHaveBeenCalledWith(lostEmailAlert);
      await flush();
      expect(resend).not.toHaveBeenCalled();
    });

    // invoice.paid has no early return: a redelivery re-runs the whole handler.
    // Only the ledger gate keeps it from emailing again, and Stripe retries for
    // about 3 days while Resend's Idempotency-Key only dedupes for 24 h.
    it("sends nothing when the same first invoice is delivered again", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(subscription());

      expect((await postEvent(firstInvoiceEvent())).status).toBe(200);
      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      expect((await postEvent(firstInvoiceEvent())).status).toBe(200);

      await flush();
      expect(buyerEmails()).toHaveLength(1);
      expect(fulfillCalls(admin)).toHaveLength(2);
    });

    // The handler re-runs on redelivery; the reservation only redeems once.
    it("redeems a first invoice coupon once and still delivers", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      admin.state.couponReservation = "reserved";
      mocks.subscriptionRetrieve.mockResolvedValue(subscription({ couponReservationId: "res_1" }));
      const finalizeCalls = () => admin.state.rpcCalls.filter((call) => call.name === "finalize_course_coupon_reservation");

      expect((await postEvent(firstInvoiceEvent())).status).toBe(200);
      await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
      expect(admin.state.couponReservation).toBe("redeemed");
      expect(finalizeCalls().map((call) => call.args)).toEqual([{ p_order_id: "res_1" }]);
      expect(fulfillCalls(admin)).toHaveLength(1);

      expect((await postEvent(firstInvoiceEvent())).status).toBe(200);
      await flush();
      expect(admin.state.couponReservation).toBe("redeemed");
      expect(finalizeCalls().every((call) => call.args.p_order_id === "res_1")).toBe(true);
      expect(admin.state.rpcCalls.some((call) => call.name === "release_course_coupon_reservation")).toBe(false);
      expect(buyerEmails()).toHaveLength(1);
    });

    // A failed renewal loses no purchase email; alerting on it would be noise
    // that spends the 5-minute throttle meant for real losses.
    it("stays silent on the access-email alert when a renewal's enrollment fails", async () => {
      const admin = createAdmin("checkout", "fulfill_paid_course_access");
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(subscription());
      const renewal = paidInvoiceEvent();
      Object.assign(renewal.data.object, { billing_reason: "subscription_cycle" });

      expect((await postEvent(renewal)).status).toBe(500);

      expect(mocks.notifyOps).not.toHaveBeenCalledWith(lostEmailAlert);
      await flush();
      expect(resend).not.toHaveBeenCalled();
    });

    describe("new-sale email to the creator", () => {
      it("sends one creator email per paid sale, keyed apart from the buyer's", async () => {
        const admin = createAdmin("checkout");
        mocks.getAdmin.mockReturnValue(admin);

        expect((await postEvent(checkoutEvent())).status).toBe(200);

        await vi.waitFor(() => expect(creatorEmails()).toHaveLength(1));
        const [email] = creatorEmails();
        expect(email.headers.get("Idempotency-Key")).toBe("order_1:creator-sale");
        expect(email.body).toMatchObject({
          from: "SkillsetMind <no-reply@skillsetmind.com>",
          to: ["creator@example.test"],
          subject: "New sale: Course",
        });
        expect(email.body.text).toContain("Amount: $100.00");
        expect(email.body.text).toContain("https://www.skillsetmind.com/teach/sales");
        expect(email.body.text).toContain("Stripe pays this sale out to your own Stripe account.");
        expect(admin.auth.admin.getUserById).toHaveBeenCalledWith("teacher_1");
        await flush();
        expect(creatorEmails()).toHaveLength(1);
      });

      it("says nothing about the buyer", async () => {
        const admin = createAdmin("checkout");
        mocks.getAdmin.mockReturnValue(admin);

        expect((await postEvent(checkoutEvent())).status).toBe(200);

        await vi.waitFor(() => expect(creatorEmails()).toHaveLength(1));
        const [email] = creatorEmails();
        const everything = [email.body.subject, email.body.html, email.body.text].join("\n");
        expect(everything).toContain("A new student");
        expect(everything).not.toContain("buyer@example.test");
        expect(everything).not.toContain("user_1");
      });

      it("sends none when the same first invoice is delivered again", async () => {
        const admin = createAdmin("checkout");
        mocks.getAdmin.mockReturnValue(admin);
        mocks.subscriptionRetrieve.mockResolvedValue(subscription());

        expect((await postEvent(firstInvoiceEvent())).status).toBe(200);
        await vi.waitFor(() => expect(creatorEmails()).toHaveLength(1));
        expect(creatorEmails()[0].headers.get("Idempotency-Key")).toBe("in_paid_1:creator-sale");
        expect((await postEvent(firstInvoiceEvent())).status).toBe(200);

        await flush();
        expect(creatorEmails()).toHaveLength(1);
      });

      it("sends none on a renewal", async () => {
        const admin = createAdmin("checkout");
        mocks.getAdmin.mockReturnValue(admin);
        mocks.subscriptionRetrieve.mockResolvedValue(subscription());
        const renewal = paidInvoiceEvent();
        Object.assign(renewal.data.object, { billing_reason: "subscription_cycle" });

        expect((await postEvent(renewal)).status).toBe(200);

        await flush();
        expect(creatorEmails()).toHaveLength(0);
        expect(fulfillCalls(admin)).toHaveLength(1);
      });

      // Free enrollment never reaches this webhook (it is a client RPC). The
      // webhook's version of "free" is a $0 order, which is not a sale.
      it("sends none for a free ($0) enrollment", async () => {
        const admin = createAdmin("checkout");
        admin.state.orderRow.amount_minor = 0;
        mocks.getAdmin.mockReturnValue(admin);
        const event = checkoutEvent();
        Object.assign(event.data.object, { amount_total: 0 });

        expect((await postEvent(event)).status).toBe(200);

        await vi.waitFor(() => expect(buyerEmails()).toHaveLength(1));
        await flush();
        expect(creatorEmails()).toHaveLength(0);
      });

      it("keeps the enrollment and answers 200 when the creator email fails", async () => {
        const admin = createAdmin("checkout");
        mocks.getAdmin.mockReturnValue(admin);
        resend.mockImplementation(async (_url, init) =>
          String(init?.body).includes("creator@example.test")
            ? new Response("{}", { status: 503 })
            : new Response('{"id":"email_1"}', { status: 200 }),
        );

        const response = await postEvent(checkoutEvent());

        expect(response.status).toBe(200);
        expect(fulfillCalls(admin)).toHaveLength(1);
        expect(admin.state.doneEvents).toContain("evt_checkout");
        await vi.waitFor(() => expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
          event: "stripe.webhook.creator_sale_email_failed",
          context: { courseId: "course_1", ownerId: "teacher_1" },
        })));
        expect(buyerEmails()).toHaveLength(1);
        expect(mocks.notifyOps).not.toHaveBeenCalledWith(lostEmailAlert);
      });
    });
  });

  // A full refund or a lost chargeback takes the course away; the certificate
  // it earned goes with it, and the public page stops vouching for it.
  describe("certificate withdrawn with the purchase", () => {
    function fullRefundEvent(id: string) {
      const event = refundEvent(id, 10000);
      event.data.object.refunded = true;
      return event;
    }

    function connectedDispute(id: string, status: string) {
      return { ...disputeClosedEvent(id, status), account: "acct_teacher" };
    }

    it("withdraws the certificate on a full refund as refund_revoked", async () => {
      const admin = createAdmin("refund");
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(fullRefundEvent("evt_full_refund"))).status).toBe(200);

      expect(admin.state.certificate.status).toBe("refund_revoked");
      expect(admin.state.enrollmentUpdates).toContainEqual(
        expect.objectContaining({ id: "user_1__course_1", status: "refunded" }),
      );
    });

    it("keeps the certificate on a partial refund", async () => {
      const admin = createAdmin("refund");
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(refundEvent("evt_partial_refund", 3000))).status).toBe(200);

      expect(admin.state.certificate.status).toBe("issued");
      expect(admin.state.certificateWrites).toBe(0);
    });

    it("withdraws the certificate as refund_revoked when a chargeback is lost", async () => {
      const admin = createAdmin("refund");
      admin.state.ledger.status = "disputed";
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(connectedDispute("evt_dispute_lost_certificate", "lost"))).status).toBe(200);

      expect(admin.state.certificate.status).toBe("refund_revoked");
    });

    it("keeps the certificate when a chargeback is won", async () => {
      const admin = createAdmin("refund");
      admin.state.ledger.status = "disputed";
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(connectedDispute("evt_dispute_won_certificate", "won"))).status).toBe(200);

      expect(admin.state.certificate.status).toBe("issued");
      expect(admin.state.certificateWrites).toBe(0);
    });

    it("treats a repeated full refund as already done: 200 both times, one write", async () => {
      const admin = createAdmin("refund");
      mocks.getAdmin.mockReturnValue(admin);
      const event = fullRefundEvent("evt_full_refund_twice");

      expect((await postEvent(event)).status).toBe(200);
      expect((await postEvent(event)).status).toBe(200);

      expect(admin.state.certificate.status).toBe("refund_revoked");
      expect(admin.state.certificateWrites).toBe(1);
    });

    // An ops revocation is final (issue_skillset_certificate refuses to
    // re-issue 'revoked'). A refund must never turn it into 'refund_revoked',
    // which a rebuy would re-issue.
    it("leaves an ops-revoked certificate untouched on a full refund", async () => {
      const admin = createAdmin("refund");
      admin.state.certificate.status = "revoked";
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(fullRefundEvent("evt_full_refund_ops_revoked"))).status).toBe(200);

      expect(admin.state.certificate.status).toBe("revoked");
      expect(admin.state.certificateWrites).toBe(0);
    });

    it.each(["refund", "lost dispute"])("retries %s after an atomic certificate failure without financial effects", async (kind) => {
      const admin = createAdmin("refund", "certificates.update");
      if (kind === "lost dispute") admin.state.ledger.status = "disputed";
      admin.state.ledger.payment_id = "pi_1";
      // Leituras posteriores veem as escritas ja commitadas, inclusive no retry.
      admin.state.saleRows = {
        orders: [admin.state.orderRow],
        payments: [{ id: "pi_1", order_id: "order_1", status: "succeeded" }],
        payout_ledger: [admin.state.ledger],
      };
      mocks.getAdmin.mockReturnValue(admin);
      const event = kind === "refund"
        ? fullRefundEvent("evt_full_refund_certificate_down")
        : connectedDispute("evt_lost_certificate_down", "lost");

      expect((await postEvent(event)).status).toBe(500);
      expect(admin.state.doneEvents).not.toContain(event.id);
      expect(admin.state.enrollmentUpdates).not.toContainEqual(
        expect.objectContaining({ status: "refunded" }),
      );
      expect(admin.state.certificate.status).toBe("issued");
      expect(admin.state.ledger.status).toBe("refunded");
      if (kind === "refund") {
        expect(admin.state.orderRow.status).toBe("refunded");
        expect(admin.state.saleRows.payments[0].status).toBe("refunded");
      }

      admin.state.failAt = undefined;
      expect((await postEvent(event)).status).toBe(200);
      expect(admin.state.doneEvents).toContain(event.id);
      expect(admin.state.certificate.status).toBe("refund_revoked");
      expect(admin.state.enrollmentUpdates).toContainEqual(
        expect.objectContaining({ id: "user_1__course_1", status: "refunded" }),
      );
      expect((await postEvent(event)).status).toBe(200);
      expect(admin.state.certificateWrites).toBe(1);
      expect(mocks.reversalCreate).not.toHaveBeenCalled();
      expect(mocks.subscriptionCancel).not.toHaveBeenCalled();
      expect(mocks.refundCreate).not.toHaveBeenCalled();
    });
  });

  // Accounts with the full Stripe dashboard: the teacher has their own keys,
  // disconnects the platform, sells outside it and writes metadata.
  describe("full-Dashboard connected accounts", () => {
    function deauthorizedEvent(id: string, account?: string) {
      return {
        id,
        type: "account.application.deauthorized",
        ...(account ? { account } : {}),
        data: { object: { id: "ca_platform", object: "application" } },
      };
    }

    // The values saved in `users`, before the fake records the filter.
    function userWriteValues(admin: ReturnType<typeof createAdmin>) {
      return admin.from.mock.results
        .map((result) => result.value as unknown as { table: string; operation: string; values: Record<string, unknown> })
        .filter((query) => query.table === "users" && query.operation === "update")
        .map((query) => query.values);
    }

    it("marks a deauthorized account as unable to charge or pay out, keeping its id", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(deauthorizedEvent("evt_deauth_1", "acct_teacher"))).status).toBe(200);
      expect((await postEvent(deauthorizedEvent("evt_deauth_2", "acct_teacher"))).status).toBe(200);

      expect(admin.state.userUpdates).toEqual([1, 2].map(() => expect.objectContaining({
        stripe_connected_account_id: "acct_teacher",
        stripe_connect_status: "disconnected",
        stripe_connect_charges_enabled: false,
        stripe_connect_payouts_enabled: false,
      })));
      expect(userWriteValues(admin).every((values) => !("stripe_connected_account_id" in values))).toBe(true);
      expect(admin.state.doneEvents).toEqual(new Set(["evt_deauth_1", "evt_deauth_2"]));
      expect(mocks.subscriptionRetrieve).not.toHaveBeenCalled();
      // Non-critical notice, only with the profile id.
      expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
        event: "stripe.connect.deauthorized",
        severity: "warn",
        context: { uid: "teacher_1" },
      }));
    });

    function accountUpdatedEvent(id: string) {
      return {
        id,
        type: "account.updated",
        account: "acct_teacher",
        data: { object: { id: "acct_teacher", object: "account", charges_enabled: true, payouts_enabled: true } },
      };
    }

    it("keeps a deauthorized account disconnected when a late account.updated arrives", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(deauthorizedEvent("evt_deauth_first", "acct_teacher"))).status).toBe(200);
      expect((await postEvent(accountUpdatedEvent("evt_account_updated_late"))).status).toBe(200);

      expect(admin.state.connectStatus).toBe("disconnected");
      expect(admin.state.userUpdates).not.toContainEqual(expect.objectContaining({ stripe_connect_status: "ready" }));
      expect(admin.state.doneEvents).toContain("evt_account_updated_late");
    });

    it("still syncs the new account a teacher creates after reconnecting", async () => {
      const admin = createAdmin("checkout");
      admin.state.connectStatus = "created";
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(accountUpdatedEvent("evt_account_updated_new"))).status).toBe(200);
      expect(admin.state.connectStatus).toBe("ready");
    });

    it("acknowledges a deauthorization for an unknown account and touches no one else", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(deauthorizedEvent("evt_deauth_unknown", "acct_unknown"))).status).toBe(200);
      // Without an account on the event there is nothing to look up.
      expect((await postEvent(deauthorizedEvent("evt_deauth_no_account"))).status).toBe(200);

      expect(admin.state.userUpdates).toEqual([
        expect.objectContaining({ stripe_connected_account_id: "acct_unknown" }),
      ]);
      expect(admin.state.doneEvents).toEqual(new Set(["evt_deauth_unknown", "evt_deauth_no_account"]));
      expect(mocks.notifyOps).not.toHaveBeenCalled();
    });

    function outsideSale(metadata: Record<string, string>) {
      const event = checkoutEvent();
      event.id = "evt_outside_sale";
      event.data.object.id = "cs_teacher_own_link";
      event.data.object.metadata = metadata;
      return event;
    }

    it.each([
      ["a payment link with no metadata", {}],
      ["the teacher's own order id", { orderId: "their_order_42", courseId: "x", userId: "y" }],
    ])("acknowledges %s on a connected account and records nothing", async (_label, metadata) => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      vi.spyOn(console, "info").mockImplementation(() => undefined);
      const event = outsideSale(metadata);

      expect((await postEvent(event)).status).toBe(200);

      expect(admin.state.doneEvents).toContain(event.id);
      expect(admin.state.rpcCalls).toEqual([]);
      expect(admin.state.paymentWrites).toEqual([]);
      expect(admin.state.orderWrites).toEqual([]);
      expect(admin.state.ledgerIds.size).toBe(0);
      expect(mocks.notifyOps).not.toHaveBeenCalled();
    });

    // The session lives in the teacher's account, which can change its metadata.
    it.each([
      ["removed", {}],
      ["altered", { orderId: "order_forged", courseId: "course_other", userId: "user_other" }],
    ])("fulfils a real sale whose orderId metadata was %s, from the order saved with its session", async (_label, metadata) => {
      const admin = createAdmin("checkout");
      admin.state.couponReservation = "reserved";
      admin.state.checkoutLock = { lock_key: "user_1__course_1", order_id: "order_1" };
      mocks.getAdmin.mockReturnValue(admin);
      const event = checkoutEvent();
      event.data.object.metadata = metadata;

      expect((await postEvent(event)).status).toBe(200);

      expect(fulfillCalls(admin).map((call) => call.args)).toEqual([
        expect.objectContaining({ p_user_id: "user_1", p_course_id: "course_1" }),
      ]);
      expect(admin.state.ledgerIds.has("order_1")).toBe(true);
      expect(admin.state.orderRow.status).toBe("paid");
      expect(admin.state.couponReservation).toBe("redeemed");
      expect(admin.state.checkoutLock).toBeNull();
      expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
        event: "stripe.webhook.checkout_metadata_mismatch",
        severity: "critical",
        context: expect.objectContaining({ orderId: "order_1", checkoutSessionId: "cs_1" }),
      }));
    });

    it("still fails a platform checkout with no order: that account is only ours", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      const event = outsideSale({});
      delete (event as { account?: string }).account;

      expect((await postEvent(event)).status).toBe(500);
      expect(admin.state.doneEvents).not.toContain(event.id);
    });

    it("still fulfils a real platform sale, and still retries it when a write fails", async () => {
      const failing = createAdmin("checkout", "payments.upsert");
      mocks.getAdmin.mockReturnValue(failing);
      expect((await postEvent(checkoutEvent())).status).toBe(500);
      expect(failing.state.doneEvents).not.toContain("evt_checkout");

      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      expect((await postEvent(checkoutEvent())).status).toBe(200);
      expect(fulfillCalls(admin)).toHaveLength(1);
      expect(admin.state.ledgerIds.has("order_1")).toBe(true);
    });

    it.each([
      ["the teacher's own order id", "their_order_42", 200],
      ["our order, before its payment row", "order_1", 500],
    ])("on a connected refund carrying %s (%s) answers %i", async (_label, orderId, status) => {
      const admin = createAdmin("refund");
      admin.state.paymentRowMissing = true;
      mocks.getAdmin.mockReturnValue(admin);
      const event = refundEvent("evt_connected_refund", 10000) as unknown as {
        account: string; data: { object: Record<string, unknown> };
      };
      event.account = "acct_teacher";
      event.data.object.payment_intent = "pi_teacher_own";
      event.data.object.metadata = { orderId };

      expect((await postEvent(event as unknown as Record<string, unknown>)).status).toBe(status);
      expect(admin.state.orderWrites).toEqual([]);
      expect(admin.state.enrollmentUpdates).toEqual([]);
    });

    function couponSubscription(metadata: Record<string, string> = {}) {
      return {
        metadata: {
          purpose: "course_subscription", courseId: "course_1", userId: "user_1", teacherId: "teacher_1",
          couponReservationId: "res_1", ...metadata,
        },
        items: { data: [{ current_period_end: 1_800_000_000 }] },
        customer: "cus_1",
        status: "active",
        cancel_at_period_end: false,
      };
    }

    function firstCouponInvoice(account = "acct_teacher") {
      const event = paidInvoiceEvent();
      event.account = account;
      Object.assign(event.data.object, { billing_reason: "subscription_create" });
      return event;
    }

    const foreignReservationAlert = expect.objectContaining({
      event: "stripe.webhook.foreign_coupon_reservation",
      severity: "critical",
      context: expect.objectContaining({ reservationId: "res_1" }),
    });

    it("still redeems this sale's own reservation on the first invoice", async () => {
      const admin = createAdmin("checkout");
      admin.state.couponReservation = "reserved";
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(couponSubscription());

      expect((await postEvent(firstCouponInvoice())).status).toBe(200);
      expect(admin.state.couponReservation).toBe("redeemed");
      expect(mocks.notifyOps).not.toHaveBeenCalledWith(foreignReservationAlert);
    });

    it.each([
      ["another course", { course_id: "course_other", user_id: "user_1" }],
      ["another buyer", { course_id: "course_1", user_id: "user_other" }],
    ])("does not redeem a reservation from %s and alerts ops", async (_label, reservationSale) => {
      const admin = createAdmin("checkout");
      admin.state.couponReservation = "reserved";
      admin.state.reservationSale = reservationSale;
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(couponSubscription());

      expect((await postEvent(firstCouponInvoice())).status).toBe(200);
      expect(admin.state.couponReservation).toBe("reserved");
      expect(admin.state.rpcCalls.map((call) => call.name)).not.toContain("finalize_course_coupon_reservation");
      expect(mocks.notifyOps).toHaveBeenCalledWith(foreignReservationAlert);
      // The sale itself is still recorded: only the foreign reservation is left out.
      expect(fulfillCalls(admin)).toHaveLength(1);
    });

    it("does not redeem anything for an invoice from an account that does not own the course", async () => {
      const admin = createAdmin("checkout");
      admin.state.couponReservation = "reserved";
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(couponSubscription());

      expect((await postEvent(firstCouponInvoice("acct_attacker"))).status).toBe(200);
      expect(admin.state.couponReservation).toBe("reserved");
      expect(admin.state.rpcCalls.map((call) => call.name)).not.toContain("finalize_course_coupon_reservation");
    });

    function expiredSubscriptionCheckout(account = "acct_teacher") {
      return {
        id: "evt_sub_checkout_expired",
        type: "checkout.session.expired",
        account,
        data: { object: {
          id: "cs_sub_1",
          mode: "subscription",
          payment_status: "unpaid",
          metadata: {
            purpose: "course_subscription", courseId: "course_1", userId: "user_1", teacherId: "teacher_1",
            couponReservationId: "res_1",
          },
        } },
      };
    }

    it("still releases this checkout's own reservation when it expires", async () => {
      const admin = createAdmin("checkout");
      admin.state.couponReservation = "reserved";
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(expiredSubscriptionCheckout())).status).toBe(200);
      expect(admin.state.couponReservation).toBe("released");
      expect(mocks.notifyOps).not.toHaveBeenCalled();
    });

    it.each([
      ["from an account that does not own the course", "acct_attacker", undefined],
      ["for another course", "acct_teacher", { course_id: "course_other", user_id: "user_1" }],
    ])("does not release a reservation %s and alerts ops", async (_label, account, reservationSale) => {
      const admin = createAdmin("checkout");
      admin.state.couponReservation = "reserved";
      admin.state.reservationSale = reservationSale;
      mocks.getAdmin.mockReturnValue(admin);

      expect((await postEvent(expiredSubscriptionCheckout(account))).status).toBe(200);
      expect(admin.state.couponReservation).toBe("reserved");
      expect(admin.state.rpcCalls.map((call) => call.name)).not.toContain("release_course_coupon_reservation");
      expect(mocks.notifyOps).toHaveBeenCalledWith(foreignReservationAlert);
    });

    // Without a reservation there is nothing to protect: an invented id must not spend the alert.
    it("stays silent for a reservation id that does not exist", async () => {
      const admin = createAdmin("checkout");
      admin.state.couponReservation = "reserved";
      mocks.getAdmin.mockReturnValue(admin);
      const event = expiredSubscriptionCheckout("acct_attacker");
      event.data.object.metadata.couponReservationId = "res_missing";

      expect((await postEvent(event)).status).toBe(200);
      expect(admin.state.couponReservation).toBe("reserved");
      expect(admin.state.rpcCalls.map((call) => call.name)).not.toContain("release_course_coupon_reservation");
      expect(mocks.notifyOps).not.toHaveBeenCalled();
    });

    // Plans only exist on the platform account; the Price id is public.
    function planSubscription() {
      return {
        id: "sub_plan_lookalike", status: "trialing", customer: "cus_x", cancel_at_period_end: false,
        metadata: { uid: "user_1" },
        trial_start: 1_800_000_000, trial_end: 1_801_000_000,
        items: { data: [{
          price: { id: planById("pro").stripePriceIds!.monthlyId },
          current_period_start: 1_800_000_000, current_period_end: 1_802_000_000,
        }] },
      };
    }

    function planSubscriptionEvent(account?: string) {
      return {
        id: `evt_plan_sub_${account ?? "platform"}`,
        type: "customer.subscription.updated",
        ...(account ? { account } : {}),
        data: { object: planSubscription() },
      };
    }

    it("never syncs a plan or records a trial from a connected-account subscription", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(planSubscription());

      expect((await postEvent(planSubscriptionEvent("acct_teacher"))).status).toBe(200);

      expect(admin.state.planSubscriptions).toEqual([]);
      expect(admin.state.userUpdates).toEqual([]);
      for (const table of ["subscriptions", "creator_plan_trials", "plan_grants"]) {
        expect(admin.from).not.toHaveBeenCalledWith(table);
      }
      expect(admin.state.doneEvents).toContain("evt_plan_sub_acct_teacher");
    });

    it("still syncs the same plan subscription from the platform account", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(planSubscription());

      expect((await postEvent(planSubscriptionEvent())).status).toBe(200);

      expect(admin.state.planSubscriptions).toEqual([
        expect.objectContaining({ id: "sub_plan_lookalike", user_id: "user_1", plan_id: "pro" }),
      ]);
      expect(admin.state.userUpdates.at(-1)?.current_plan_id).toBe("pro");
      expect(admin.from).toHaveBeenCalledWith("creator_plan_trials");
    });

    it("never marks a plan past due from a connected account's own failed invoice", async () => {
      const admin = createAdmin("checkout", undefined, true);
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValueOnce({ id: "sub_1", metadata: {} });

      expect((await postEvent(failedInvoiceEvent())).status).toBe(200);
      expect(admin.from).not.toHaveBeenCalledWith("subscriptions");
      expect(admin.state.doneEvents).toContain("evt_invoice_failed");
    });

    // The teacher's own subscription marked as a course one, with a course that
    // does not exist here: 2xx, nothing saved, log only (no alert).
    function unknownCourseSubscription() {
      return {
        id: "sub_unknown_course", status: "active", customer: "cus_x", cancel_at_period_end: false,
        metadata: { purpose: "course_subscription", courseId: "course_unknown", userId: "user_1", teacherId: "teacher_1" },
        items: { data: [{ price: { recurring: { interval: "month" } }, current_period_end: 1_900_000_000 }] },
      };
    }

    function expectNothingRecorded(admin: ReturnType<typeof createAdmin>, eventId: string) {
      expect(admin.state.doneEvents).toContain(eventId);
      expect(fulfillCalls(admin)).toEqual([]);
      expect(admin.state.orderWrites).toEqual([]);
      expect(admin.state.paymentWrites).toEqual([]);
      expect(admin.state.ledgerIds.size).toBe(0);
      // Reads the saved row (there is none), never writes.
      const courseSubscriptionWrites = admin.from.mock.results
        .map((result) => result.value as unknown as { table: string; operation: string })
        .filter((query) => query.table === "course_subscriptions" && query.operation !== "select");
      expect(courseSubscriptionWrites).toEqual([]);
      expect(mocks.notifyOps).not.toHaveBeenCalled();
    }

    // A subscription of ours (row saved by invoice.paid) whose courseId was swapped
    // in the teacher's dashboard for a course that does not exist.
    const savedRow = { id: "sub_unknown_course", course_id: "course_1", user_id: "user_1", teacher_id: "teacher_1" };
    const mismatchAlert = (subscriptionId: string) => expect.objectContaining({
      event: "stripe.course_subscription.metadata_mismatch",
      severity: "critical",
      context: expect.objectContaining({ subscriptionId }),
      // Per connected account: one teacher cannot flood or silence another's alert.
      throttleKey: expect.stringMatching(/^stripe\.course_subscription\.metadata_mismatch:acct_/),
    });

    it("books a renewal of our subscription from the saved row when its courseId was edited", async () => {
      const admin = createAdmin("checkout");
      // The invoice points to sub_1: the saved row belongs to this subscription.
      admin.state.savedCourseSubscription = { ...savedRow, id: "sub_1" };
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(unknownCourseSubscription());
      const renewal = paidInvoiceEvent();
      Object.assign(renewal.data.object, { billing_reason: "subscription_cycle" });

      expect((await postEvent(renewal)).status).toBe(200);

      expect(fulfillCalls(admin).map((call) => call.args)).toEqual([
        expect.objectContaining({ p_user_id: "user_1", p_course_id: "course_1", p_subscription_id: "sub_1" }),
      ]);
      expect(admin.state.ledgerIds.has("in_paid_1")).toBe(true);
      expect(mocks.notifyOps).toHaveBeenCalledWith(mismatchAlert("sub_1"));
    });

    it("revokes the saved course on cancel when the courseId was edited", async () => {
      const admin = createAdmin("checkout");
      admin.state.savedCourseSubscription = { ...savedRow };
      admin.state.enrollmentRow = {
        status: "active", source: "subscription", subscription_id: "sub_unknown_course", progress_percent: 40,
      };
      mocks.getAdmin.mockReturnValue(admin);
      const canceled = { ...unknownCourseSubscription(), status: "canceled" };
      mocks.subscriptionRetrieve.mockResolvedValue(canceled);

      const response = await postEvent({
        id: "evt_edited_course_canceled", type: "customer.subscription.deleted", account: "acct_teacher",
        data: { object: canceled },
      });

      expect(response.status).toBe(200);
      expect(admin.state.enrollmentRow?.status).toBe("revoked");
      expect(admin.state.enrollmentUpdates).toContainEqual(
        expect.objectContaining({ id: "user_1__course_1", status: "revoked" }),
      );
      expect(mocks.notifyOps).toHaveBeenCalledWith(mismatchAlert("sub_unknown_course"));
    });

    it("still retries an early refund of our subscription whose courseId was edited", async () => {
      const admin = createAdmin("checkout");
      admin.state.saleRows = { orders: [], payments: [], payout_ledger: [] };
      admin.state.savedCourseSubscription = { ...savedRow };
      mocks.getAdmin.mockReturnValue(admin);
      const metadata = unknownCourseSubscription().metadata;
      mocks.invoicePaymentsList.mockImplementation(async function* () {
        yield { invoice: { id: "in_x", parent: { subscription_details: { subscription: "sub_unknown_course", metadata } } } };
      });
      const event = refundEvent("evt_edited_course_refund", 10000);

      const response = await postEvent({
        ...event, account: "acct_teacher",
        data: { object: { ...event.data.object, payment_intent: "pi_teacher_sub", refunded: true } },
      });

      expect(response.status).toBe(500);
    });

    // A single rule: with a saved row, deleting or swapping metadata keys does not change
    // the course, learner or teacher (the course owner). The metadata is only compared.
    function ourSubscription(edit: (metadata: Record<string, string>) => void = () => undefined) {
      const metadata: Record<string, string> = {
        purpose: "course_subscription", courseId: "course_1", userId: "user_1", teacherId: "teacher_1",
      };
      edit(metadata);
      return { ...unknownCourseSubscription(), id: "sub_1", metadata };
    }
    const deleting = (key: string) => (metadata: Record<string, string>) => { delete metadata[key]; };

    function renewalInvoice() {
      const renewal = paidInvoiceEvent();
      Object.assign(renewal.data.object, { billing_reason: "subscription_cycle" });
      return renewal;
    }

    it.each(["purpose", "courseId", "userId", "teacherId"])(
      "books a renewal from the saved row when metadata %s was deleted", async (key) => {
        const admin = createAdmin("checkout");
        admin.state.savedCourseSubscription = { ...savedRow, id: "sub_1" };
        mocks.getAdmin.mockReturnValue(admin);
        mocks.subscriptionRetrieve.mockResolvedValue(ourSubscription(deleting(key)));

        expect((await postEvent(renewalInvoice())).status).toBe(200);

        expect(fulfillCalls(admin).map((call) => call.args)).toEqual([
          expect.objectContaining({ p_user_id: "user_1", p_course_id: "course_1", p_subscription_id: "sub_1" }),
        ]);
        expect(admin.state.ledgerIds.has("in_paid_1")).toBe(true);
        expect(mocks.notifyOps).toHaveBeenCalledWith(mismatchAlert("sub_1"));
      },
    );

    it.each(["purpose", "courseId", "userId"])(
      "revokes the saved student on cancel when metadata %s was deleted", async (key) => {
        const admin = createAdmin("checkout");
        admin.state.savedCourseSubscription = { ...savedRow, id: "sub_1" };
        admin.state.enrollmentRow = { status: "active", source: "subscription", subscription_id: "sub_1", progress_percent: 40 };
        mocks.getAdmin.mockReturnValue(admin);
        const canceled = { ...ourSubscription(deleting(key)), status: "canceled" };
        mocks.subscriptionRetrieve.mockResolvedValue(canceled);

        const response = await postEvent({
          id: `evt_cancel_without_${key}`, type: "customer.subscription.deleted", account: "acct_teacher",
          data: { object: canceled },
        });

        expect(response.status).toBe(200);
        expect(admin.state.enrollmentUpdates).toContainEqual(
          expect.objectContaining({ id: "user_1__course_1", status: "revoked" }),
        );
        expect(mocks.notifyOps).toHaveBeenCalledWith(mismatchAlert("sub_1"));
      },
    );

    it("keeps the saved student when only userId was changed", async () => {
      const admin = createAdmin("checkout");
      admin.state.savedCourseSubscription = { ...savedRow, id: "sub_1" };
      mocks.getAdmin.mockReturnValue(admin);
      const edited = ourSubscription((metadata) => { metadata.userId = "user_other"; });
      mocks.subscriptionRetrieve.mockResolvedValue(edited);

      expect((await postEvent({
        id: "evt_user_edited", type: "customer.subscription.updated", account: "acct_teacher", data: { object: edited },
      })).status).toBe(200);
      expect((await postEvent(renewalInvoice())).status).toBe(200);

      expect(admin.state.savedCourseSubscription).toMatchObject({ id: "sub_1", user_id: "user_1", course_id: "course_1" });
      expect(fulfillCalls(admin).map((call) => call.args)).toEqual([
        expect.objectContaining({ p_user_id: "user_1", p_course_id: "course_1" }),
      ]);
      expect(mocks.notifyOps).toHaveBeenCalledWith(mismatchAlert("sub_1"));
    });

    it.each([
      ["subscription event first", ["subscription", "invoice"]],
      ["invoice first", ["invoice", "subscription"]],
    ])("starts a new subscription with no saved row (%s)", async (_label, order) => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      const fresh = ourSubscription();
      mocks.subscriptionRetrieve.mockResolvedValue(fresh);
      const firstInvoice = paidInvoiceEvent();
      Object.assign(firstInvoice.data.object, { billing_reason: "subscription_create" });

      for (const step of order) {
        const event = step === "invoice"
          ? firstInvoice
          : { id: "evt_new_sub_created", type: "customer.subscription.created", account: "acct_teacher", data: { object: fresh } };
        expect((await postEvent(event)).status).toBe(200);
      }

      expect(fulfillCalls(admin).map((call) => call.args)).toEqual([
        expect.objectContaining({ p_user_id: "user_1", p_course_id: "course_1", p_subscription_id: "sub_1" }),
      ]);
      expect(admin.state.ledgerIds.has("in_paid_1")).toBe(true);
      expect(admin.state.savedCourseSubscription).toMatchObject({ id: "sub_1", user_id: "user_1", course_id: "course_1" });
      expect(mocks.notifyOps).not.toHaveBeenCalledWith(expect.objectContaining({
        event: "stripe.course_subscription.metadata_mismatch",
      }));
    });

    it("acknowledges a paid invoice for an unknown course on a connected account", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      vi.spyOn(console, "info").mockImplementation(() => undefined);
      mocks.subscriptionRetrieve.mockResolvedValue(unknownCourseSubscription());

      expect((await postEvent(paidInvoiceEvent())).status).toBe(200);
      expectNothingRecorded(admin, "evt_invoice_paid");
    });

    it("still retries a platform paid invoice whose course is missing", async () => {
      const admin = createAdmin("checkout");
      mocks.getAdmin.mockReturnValue(admin);
      mocks.subscriptionRetrieve.mockResolvedValue(unknownCourseSubscription());
      const event = paidInvoiceEvent();
      delete (event as { account?: string }).account;

      expect((await postEvent(event)).status).toBe(500);
      expect(admin.state.doneEvents).not.toContain(event.id);
    });

    it("acknowledges a lifecycle event for an unknown course on a connected account", async () => {
      const admin = createAdmin("checkout");
      admin.state.enrollmentRow = { status: "revoked", source: "subscription", subscription_id: "sub_unknown_course" };
      mocks.getAdmin.mockReturnValue(admin);
      vi.spyOn(console, "info").mockImplementation(() => undefined);
      mocks.subscriptionRetrieve.mockResolvedValue(unknownCourseSubscription());

      const response = await postEvent({
        id: "evt_unknown_course_sub", type: "customer.subscription.updated", account: "acct_teacher",
        data: { object: unknownCourseSubscription() },
      });

      expect(response.status).toBe(200);
      expectNothingRecorded(admin, "evt_unknown_course_sub");
      expect(admin.state.enrollmentUpdates).toEqual([]);
    });

    it.each([
      ["an unknown course", "course_unknown", 200],
      ["our course, before its sale records", "course_1", 500],
    ])("on a connected refund of a subscription invoice for %s (%s) answers %i", async (_label, courseId, status) => {
      const admin = createAdmin("checkout");
      admin.state.saleRows = { orders: [], payments: [], payout_ledger: [] };
      mocks.getAdmin.mockReturnValue(admin);
      const metadata = { ...unknownCourseSubscription().metadata, courseId };
      mocks.invoicePaymentsList.mockImplementation(async function* () {
        yield { invoice: { id: "in_x", parent: { subscription_details: { subscription: "sub_unknown_course", metadata } } } };
      });
      const event = refundEvent("evt_unknown_course_refund", 10000);

      const response = await postEvent({
        ...event, account: "acct_teacher",
        data: { object: { ...event.data.object, payment_intent: "pi_teacher_sub", refunded: true } },
      });

      expect(response.status).toBe(status);
      expect(admin.state.saleRows).toEqual({ orders: [], payments: [], payout_ledger: [] });
    });

    // STRIPE_CONNECT_APPLICATION_ID: a new subscription (no saved row) only counts if
    // Stripe says our application created it. Without the variable, nothing changes.
    describe("subscription.application", () => {
      function appSubscription(application: unknown) {
        return { ...ourSubscription(), application };
      }

      function firstInvoice() {
        const invoice = paidInvoiceEvent();
        Object.assign(invoice.data.object, { billing_reason: "subscription_create" });
        return invoice;
      }

      const createdEvent = (object: unknown) => ({
        id: "evt_app_sub_created", type: "customer.subscription.created", account: "acct_teacher", data: { object },
      });

      it.each([
        ["unset", undefined],
        ["empty", ""],
      ])("changes nothing while the variable is %s", async (_label, value) => {
        if (value !== undefined) vi.stubEnv("STRIPE_CONNECT_APPLICATION_ID", value);
        const admin = createAdmin("checkout");
        mocks.getAdmin.mockReturnValue(admin);
        mocks.subscriptionRetrieve.mockResolvedValue(appSubscription(null));

        expect((await postEvent(createdEvent(appSubscription(null)))).status).toBe(200);
        expect((await postEvent(firstInvoice())).status).toBe(200);

        expect(admin.state.savedCourseSubscription).toMatchObject({ id: "sub_1", user_id: "user_1" });
        expect(fulfillCalls(admin)).toHaveLength(1);
        expect(admin.state.ledgerIds.has("in_paid_1")).toBe(true);
      });

      it.each([
        ["the teacher's own keys", null],
        ["another application", "ca_other"],
        ["another application, expanded", { id: "ca_other", object: "application" }],
      ])("ignores a new subscription created by %s", async (_label, application) => {
        vi.stubEnv("STRIPE_CONNECT_APPLICATION_ID", "ca_ours");
        vi.spyOn(console, "info").mockImplementation(() => undefined);
        const admin = createAdmin("checkout");
        mocks.getAdmin.mockReturnValue(admin);
        const subscription = appSubscription(application);
        mocks.subscriptionRetrieve.mockResolvedValue(subscription);

        expect((await postEvent(createdEvent(subscription))).status).toBe(200);
        expect((await postEvent(firstInvoice())).status).toBe(200);

        expect(admin.state.savedCourseSubscription).toBeUndefined();
        expect(fulfillCalls(admin)).toEqual([]);
        expect(admin.state.ledgerIds.size).toBe(0);
        expect(admin.state.orderWrites).toEqual([]);
        expect(admin.state.paymentWrites).toEqual([]);
        // Teacher's own keys (null): expected, no alarm. Another application id
        // may be the wrong variable (every new learner without access): critical alarm.
        if (application === null) {
          expect(mocks.notifyOps).not.toHaveBeenCalled();
        } else {
          expect(mocks.notifyOps).toHaveBeenCalledWith(expect.objectContaining({
            event: "stripe.course_subscription.unknown_application",
            severity: "critical",
            context: expect.objectContaining({ applicationId: "ca_other" }),
          }));
        }
      });

      it.each([
        ["subscription event first, id", ["subscription", "invoice"], "ca_ours"],
        ["invoice first, expanded", ["invoice", "subscription"], { id: "ca_ours", object: "application" }],
      ])("still starts our own new subscription (%s)", async (_label, order, application) => {
        vi.stubEnv("STRIPE_CONNECT_APPLICATION_ID", "ca_ours");
        const admin = createAdmin("checkout");
        mocks.getAdmin.mockReturnValue(admin);
        const subscription = appSubscription(application);
        mocks.subscriptionRetrieve.mockResolvedValue(subscription);

        for (const step of order) {
          expect((await postEvent(step === "invoice" ? firstInvoice() : createdEvent(subscription))).status).toBe(200);
        }

        expect(fulfillCalls(admin).map((call) => call.args)).toEqual([
          expect.objectContaining({ p_user_id: "user_1", p_course_id: "course_1", p_subscription_id: "sub_1" }),
        ]);
        expect(admin.state.ledgerIds.has("in_paid_1")).toBe(true);
        expect(admin.state.savedCourseSubscription).toMatchObject({ id: "sub_1", user_id: "user_1" });
      });

      it("keeps a subscription we already saved, whatever its application", async () => {
        vi.stubEnv("STRIPE_CONNECT_APPLICATION_ID", "ca_ours");
        const admin = createAdmin("checkout");
        admin.state.savedCourseSubscription = { ...savedRow, id: "sub_1" };
        mocks.getAdmin.mockReturnValue(admin);
        mocks.subscriptionRetrieve.mockResolvedValue(appSubscription(null));

        expect((await postEvent(renewalInvoice())).status).toBe(200);
        expect(fulfillCalls(admin)).toHaveLength(1);
        expect(admin.state.ledgerIds.has("in_paid_1")).toBe(true);
      });

      it.each([
        ["another application", "ca_other", 200],
        ["ours, before its sale records", "ca_ours", 500],
      ])("on an early refund of a new subscription from %s (%s) answers %i", async (_label, application, status) => {
        vi.stubEnv("STRIPE_CONNECT_APPLICATION_ID", "ca_ours");
        const admin = createAdmin("checkout");
        admin.state.saleRows = { orders: [], payments: [], payout_ledger: [] };
        mocks.getAdmin.mockReturnValue(admin);
        mocks.subscriptionRetrieve.mockResolvedValue(appSubscription(application));
        const metadata = ourSubscription().metadata;
        mocks.invoicePaymentsList.mockImplementation(async function* () {
          yield { invoice: { id: "in_x", parent: { subscription_details: { subscription: "sub_1", metadata } } } };
        });
        const event = refundEvent("evt_app_refund", 10000);

        const response = await postEvent({
          ...event, account: "acct_teacher",
          data: { object: { ...event.data.object, payment_intent: "pi_app_sub", refunded: true } },
        });

        expect(response.status).toBe(status);
        expect(admin.state.saleRows).toEqual({ orders: [], payments: [], payout_ledger: [] });
      });
    });
  });
});
