# DAWANA Operations 2.0: controlled post-release backfill

This is a runbook, not approval to operate production. Do not run any apply
commands until the owner accepts the tested commit, approves deploy and the
specific backfill, and confirms the exact production target. PR #118 adds no
schema migration. Do not change feature flags, seed configurations, permissions
or payment mode as part of backfill.

## 1. Preflight and decision

1. Confirm the deployed release matches the reviewed SHA; verify backend and
   frontend health, operational access with the correct staff roles, and actual
   database server/name using the approved deployment tooling. Do not use a
   browser/HTTP endpoint for scheduler administration.
2. Take a fresh encrypted database backup with current restore instructions.
   Verify the archive, restore it only in an approved isolated environment, and
   check that current release migrations and read-only reports work there. Do
   not copy production credentials, photos or personal rows into general test
   environments or reports. Use synthetic fixtures for release rehearsal.
3. Scope to the active DIC 2026 edition, named permissioned staff actors, existing
   class and housing configurations, and approved ID authority. Record only
   aggregate counts: verified paid, unassigned classes, housing and ID states,
   and unresolved payments. Separate held/revoked/duplicate/manual cases.
4. If a release check or candidate count disagrees with the approved plan, stop.
   Escalate to the appropriate staff lead. Never relabel unverified payments as
   paid, reconstruct private information, or reset held jobs to force a result.

The shell examples run from the approved backend application environment. Set
`$DB_NAME` to the *confirmed* target name, `$EDITION_ID` to the confirmed active
DIC 2026 edition, and actor IDs only to existing authorized identities.

## 2. Payment recovery first

Read-only preview performs no verification calls and no writes:

```sh
python manage.py reconcile_dic_payments --edition "$EDITION_ID" --payments-only --limit 5
```

If approved, execute a small batch with existing server-only Paystack credentials
and the configured environment; no new charges or credentials are generated:

```sh
python manage.py reconcile_dic_payments --edition "$EDITION_ID" --payments-only --limit 5 \
  --database-name "$DB_NAME" --apply
```

The report contains checked, settled and unavailable counts. Settlement still
uses trusted provider evidence, recorded pricing, cutoffs, transaction locks,
and existing exception rules. Review mismatches, late/duplicate payments, and
transport issues in Finance without weakening any evidence checks. Standard
settlement follow-ups still run through the existing application hooks even
when the separate class sweep is omitted. Reconcile a fresh preview before
another approved batch; do not loop blindly on permanent or held cases.

### Periodic reconciliation at zero added cost

Existing post-payment callbacks/webhooks, authorized login recovery and manual
Finance verification remain the defaults. If the *current DAWANA host already*
offers a scheduler in the present plan and it can access the same private
network and application environment, schedule only the bounded payment command
above. Use a single schedule every 15 minutes initially, explicit edition
and exact database, non-overlap enforced by the existing host scheduler (or
local `flock` if this is an authorized shell on one existing host). Keep
provider credentials in the existing secret environment and use status/count
logs only. Stop on wrong target/edition, configuration error, sustained
provider failures, or after reconciliation closeout. Validate in synthetic
staging first. Do not start dedicated scheduler/worker infrastructure, add a
public endpoint, or use a keep-alive or an unauthenticated browser job. A
schedule has **not** been activated or verified on the production host. If no
existing free scheduler and private execution path are available, keep the
existing event-driven/manual flow rather than add a service or expose a route.
A separate Render cron job is not free ([Render cron billing](https://render.com/docs/cronjobs#compute-plans-and-billing)).
Render Free web services also lack shell and one-off execution ([Render Free limits](https://render.com/docs/free#other-limitations));
do not assume either access method is available on DAWANA's current plan.

## 3. Camp Classes

Preview with a staff identity that has Camp Classes permission:

```sh
python manage.py backfill_dic_camp_classes --database-name "$DB_NAME" \
  --edition "$EDITION_ID" --actor "$CLASS_ACTOR_ID"
```

After approving the count and confirming active Ta'lim, Tahdheeb and Da'wah
classes and the 23 December 2026 age reference, apply with the exact preview
count. The command recalculates under the same edition lock as manual writes.
It refuses a changed count; it does not overwrite any existing assignment,
including assignments to an inactive class. The count confirms scope size, not
a guarantee that the same individuals remained eligible between preview and
apply. The same eligibility rules and actor audit apply to the Operations action.

```sh
python manage.py backfill_dic_camp_classes --database-name "$DB_NAME" \
  --edition "$EDITION_ID" --actor "$CLASS_ACTOR_ID" \
  --apply --expected-count "$APPROVED_COUNT"
```

Compare remaining eligible/unassigned counts and immutable audit records. Campers
below the automatic age range or without an approved basis for an age
recommendation remain for reviewed staff action. Preserve any manual assignment.

## 4. Housing and Digital IDs

Review approved housing inventory, policy/fingerprint and staff authority before
using the existing bounded job runner; it also drains queued account verification
emails. It never verifies new payments. Run only if this mail delivery effect
is approved.

```sh
python manage.py process_dic_followups --database-name "$DB_NAME" \
  --edition "$EDITION_ID" --actor "$HOUSING_ACTOR_ID" --limit 5
```

Review housing counts, held reasons and no duplicate active allocations.
For Digital IDs, use the existing separate command only when automation is
already approved and enabled, a dedicated ID authority has been verified, and
the target is the exact approved PostgreSQL database. Backfill does not reset
held/failed/completed jobs, and never reissues manually revoked IDs as a blanket
operation. Review held jobs in Operations before individual authorized retries.

```sh
python manage.py process_camper_fulfillment --database-name "$DB_NAME" \
  --edition "$EDITION_ID" --approve-writes --backfill --limit 5
```

Reconcile before/after counts and audit trails. No test should use live payment,
outbound email or production records. Operational remediation is through the
normal audited corrections or a separately approved restore, not deleting or
rolling back real records based on a failed batch.
