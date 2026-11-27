# F-LOAD-002 — короткие транзакции создания диалога

On 19 November 2026 the owner approved this portal fix for the Netcup migration
before DNS cutover. The candidate was built from `d85cb9a` and the uncommitted
changes on `fix/thread-bootstrap-claims`, including the independently verified
pool fix. Commit `c2847fc` subsequently recorded the accepted backend sources.
Architecture amendment to D-019: serialize short local state transitions with a
tenant/contact advisory **try** lock; never hold transaction/connection over I/O.
Browser contract, private/group access, messages and send ledger stay unchanged.

## State and authority

Add one durable table `portal_chat_thread_bootstraps` through additive0027migration:
tenant/thread ownership, exact contact/inbox, upstream baseURL/account snapshot,
random owner token, stable proposed ContactInbox source ID, phase, leaseUntil,
previous staleConversationId, timestamps. Unique tenant/thread and tenant/contact/
inbox; thread FK cascade is only when the thread itself is explicitly removed.
No existing row rewrite/reset. State bounded to one row per existing thread.

Phases: `preparing`, `creating`, `complete`, `conflict`.
Short claim transaction checks active tenant/current connection snapshot and exact
thread/contact/inbox plus fresh mapping. Existing ready mapping wins. New claim
uses random token and stable source candidate. Same-key contenders return current
bounded unavailable result immediately; no sleeping/polling while holding DB.
Lease90seconds. Expired preparing claim can change owner; expired creating claim
can only acquire **reconciliation**, never permission for another create POST.
Completed claim may start a new generation only for a caller-confirmed stale
mapping matching the stored prior result. Foreign source or identity drift fails
closed; conflict requires operator investigation, no automatic new POST.

All source lookups/creation, conversation lookups/creation and access refresh run
outside DB. Before POST, one short fenced transition stores resolved source and
`creating` durably. CAS includes owner token, tenant/thread, phase, exact contact/
inbox/connection and expected mapping. Only a winner can issue one POST.
Once creating is stored, process death/timeout/HTTPerror/DBerror is ambiguous:
keep state; retry only bounded lookup. A delayed old executor cannot publish after
owner changes, and its pending POST cannot be fenced upstream by local lease.

ContactInbox creation always reuses the persisted proposed source candidate.
Pinned native API channel unique(inbox_id,source_id) prevents duplicates for that
candidate; do not use fresh random IDs on retry. Verify returned/resolved source
against exact contact and inbox. Multiple conflicting source bindings fail closed.
Before conversation creation, check existing exact source conversations: one
matching result restores binding, multiple -> conflict, zero permits POST only
in preparing. `creating` + zero stays unavailable; no blind retry even after lease.

New narrow internal Chatwoot client lookup validates source/contact/inbox/Channel::Api
using exact account-scoped endpoint, payload.account_id equal to the stored
account snapshot, payload.inbox_id, meta.sender.id and meta.channel. Missing,
non-integer or foreign account_id is unavailable/conflict: no publish or POST. Source identity comes from the server-side source_id filter AND
a separate exact contact-details lookup with include_contact_inboxes=true; that
lookup validates contact.id and each source_id/inbox.id. Conversation list payload
does NOT expose contact_inbox (the webhook presenter is a different contract). Read at
most one page with `status=all` and exact `source_id`. Require integer
`data.meta.all_count`: 0 AND empty payload is the only valid zero; 1 AND exactly
one fully validated payload is the only publishable match; >1 is conflict.
Count/payload disagreement, absent/malformed metadata, or foreign identity is
unavailable/conflict, never permission to POST. No first-page-only inference. Validate the returned create ID against an exact source lookup
before publishing. IDs from browser never select this state. Refresh normal
person/group authority before dispatch and before publishing; existing send path
still enforces access. Unavailable pending uses existing mapping-unavailable reason.

## Explicit operator recovery for uncertain zero

A `creating` claim with zero matches remains blocked automatically. Recovery has
an explicit, durable operator path, not an endless blind retry:

1. Read the exact tenant/thread, owner token, phase, connection/source identity
   and mapping from the claim. Perform the strict lookup above: one match can
   be reconciled normally; multiple/foreign results require investigation.
2. For zero, enter a separately authorized maintenance window. Stop incoming
   portal traffic and ALL portal executors for this tenant/deployment, including
   old releases. Drain/stop the native Chatwoot HTTP executors which could still
   execute the earlier POST, and confirm no corresponding DB transaction remains.
   Lease expiry, elapsed timeout or HTTP cancellation alone is NOT quiescence.
   Keep portal writers stopped; restart only isolated native HTTP service after
   the previous executors have terminated. Never kill arbitrary customer DB work.
3. Capture a non-secret maintenance receipt with operator identity, evidence
   reference/hash, terminated executor identities, current claim owner token,
   exact connection/contact/inbox/source and a fresh strict zero lookup result.
   If quiescence cannot be established, leave blocked; do not authorize POST.
4. A narrow local operator command accepts this receipt, checks exact current
   claim/connection/mapping with CAS, repeats the strict zero lookup outside a
   transaction and, in one short transaction, rotates the token and resets phase
   to `preparing` while retaining the same stable source candidate. It appends
   `thread_bootstrap_retry_authorized` to existing `portal_admin_audit_events`
   with operator identity and receipt digest/identity, not credentials. Only this
   explicit operation authorizes another POST. Changed token/source/connection,
   nonzero/malformed result or absent receipt fails closed. No browser endpoint.
5. Resume portal after recording success; ordinary runtime resumes creation with
   the preserved source. If the operator command crashes before commit, neither
   reset nor audit commits; after commit both remain durable and can be inspected.

The command is intended for controlled recovery, not unattended automation.
Implement/test it in this slice with synthetic data; no production maintenance is
implied. Acceptance includes crash between durable `creating` and POST, blocked
ordinary retry, quiesced zero recovery, stale receipt rejection, atomic audit and
subsequent successful creation. Existing one-match recovery needs no reset.

## Plan review disposition

Independent review: two Important findings accepted — exact pagination/count
contract and uncertain-zero operator recovery. Those and the subsequently found conversation-list vs webhook payload mismatch
are accepted and addressed above; focused
re-review GO recorded in infrastructure netcup-m3-portal-bootstrap-plan-20261119.md. No product contract change required.

## Load and failure model

Warm mapped threads bypass claims. Cold request performs a constant number of
short indexed DB transitions and at most one external create. No new background
worker, scan, queue, per-request durable heartbeat or timer. Same-key waiters do
one short claim attempt and return unavailable; no upstream bootstrap amplification.
Recovery lookups at most once per90second claim window. HTTP calls retain native
15second deadline. Connection released even if an upstream fake never completes.

## Verification and closure

- Real PG max1: held Chatwoot request, second tenant/thread DB query still completes.
- Concurrent same-key requests and independent keys; only one external POST,
  controls return unavailable/ready without accumulating DB waiters.
- Distinct tenant, contact, inbox and source; stale token cannot persist or dispatch.
- Crash before source save/before creating/after creating; external response lost;
  late old executor; exact0/1/multiple reconcile results; known stale mapping.
- Non-atomic upstream fake models lookup/create race; never assume native
  lock_to_single_conversation is an atomic idempotency key.
- Existing first send/private/group/recovery/dedupe regression; additive migration
  preserving populated DB; no native Chatwoot schema/code change for this fix.
- Independent architecture/final code review; lint/build/fullbackend gate on final
  tree; affected real synthetic load, then exact portal artifact+schema in M3
  coherent postwrite forward restore and cutover docs.

Source references: CW4.20 d64f955 ConversationBuilder (last||create),
ContactInboxBuilder and unique inbox/source constraint, EventDataPresenter,
ConversationFinder source filter. Final closure is recorded below.

## Isolated acceptance — 2026-11-19

Implementation and independent final review are complete. Required lint/build
and full1019backend tests pass on the reviewed runtime tree. Netcup synthetic
acceptance of immutable image96c0bfb9 passed five concurrent cold clients,
dedupe, replies/hidden notes and populated additive0027 preservation. The
existing950request load ledger remained intact. No production deployment.
F-LOAD-002 and the migration finding `F-LOAD-003-thread-bootstrap-pool-self-deadlock`
are closed. The separate historical `F-LOAD-003-multi-instance-realtime` remains
deferred and unchanged; these two records had reused the numeric identifier. The same image/schema passed the actual
M3 coherent postwrite offhost backup, compatible restore and resumed pending work.
Both databases/roles/sequences,47acknowledged messages,1private note,760files and
7portal state tables were preserved. Pending delivery recovered exactly once;
original signed UUID and client key retries deduped. Independent recovery review
GO; receipt SHA049eba6c08e25b32b4c184f549d75f0fc54874f63d99c379b629e967ef67ee03.
At this rehearsal checkpoint Timeweb still served `4f83429`.
The two closed finding files were removed after docs-preservation audit as
required by AGENTS.md Findings Workflow; this plan retains their closure record.
Evidence/reviews live in lancora-production-infrastructure evidence/2026-11-18-netcup-m3
and docs/reviews/netcup-m3-portal-bootstrap-code-20261119.md.

## Production acceptance — 2026-11-20

M4 installed the verified claims backend and applied 0027 on Netcup.
The owner confirmed new conversation delivery, the agent reply in the portal,
the staff-only note and an existing attachment. Exact deployed identity and
tenant status are in [production server notes](../operations/production-server-notes.md).
