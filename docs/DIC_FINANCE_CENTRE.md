# DIC Finance Centre — operator and controlled release guide

## Operator workflow

- **Overview:** verified registration revenue, other income, total income, actual expenses and available recorded balance. The balance is a ledger position, not Paystack's settlement or a verified bank balance.
- **Record income:** enter the received amount, actual receipt date and source (donation, sponsorship or other). Optional donor and notes. An authorised final recorder saves once; no draft stage for new ordinary records.
- **Record expenses:** choose general camp funds or an approved specific income, enter the date, then add one or more items. The system validates remaining allocation and saves the complete batch atomically. An allocation does not add another accounting transaction. Actual amounts are stored in integer kobo.
- **Transactions:** filter by date, type and search. View registration payments read-only. Authorized corrections can change or void manual records with an audit history. Linked income cannot be voided until its active expenses have been explicitly reassigned (to general funds or another valid source). Lowering the income below its committed expense allocation is rejected. Deletion retains the original record and a private revision trail.
- **Historical records:** existing draft/submitted/unpaid records are retained, labelled as excluded from received/spent totals, and must be reviewed explicitly. No migration silently promotes a draft or invents payment evidence. A historical simple manual entry can be confirmed received/spent through its details only if the original simple-record audit evidence exists and the officer has final recording and reconciliation authority; explicit attestation and an audit revision are required. Formal legacy workflows, budgets, receipts and reconciliation remain separately permission-gated.
- **Reports:** download a comprehensive PDF or Excel workbook for all records or a date period. Opening balance contains earlier recognized records; period income and expenditure are separate; closing = opening + period income − period expenses. Registration receipts are recognized once, using verified provider evidence and documented adjustments attributed to the original paid date (a restated receipt basis, not a settlement statement). Date boundaries use Africa/Lagos. Linked allocations are a memorandum schedule, not additional income or expenses.

## Existing permissions, no automatic grants

All access requires an active staff account plus `dic.can_view_dic_operations` and `dic.can_view_dic_finance`. Details and actions also require `dic_finance.can_view_details_finance`.

| Capability | Additional existing Django permissions |
| --- | --- |
| Save final income | `dic_finance.can_record_income_finance` and `dic_finance.can_approve_finance` |
| Save final expense batch | `dic_finance.can_submit_expense_finance` and `dic_finance.can_confirm_payment_finance` |
| Edit/void manual income or expense | Corresponding final recording permissions plus `dic_finance.can_reconcile_finance` |
| Download PDF/Excel | `dic_finance.can_export_finance` |
| Manage budget/categories | `dic_finance.can_manage_budget_finance` |
| Provider reconciliation | `dic_finance.can_reconcile_finance` (never marks a Paystack attempt successful) |

Staff who only possessed legacy draft creation permissions do not gain authority to record final money automatically. Permission assignments remain the owner's decision.

## Release gate

This release introduces one additive schema migration: `dic_finance.0002_manual_ledger`. It adds nullable funding and request identifiers, source category and soft-deletion audit fields, an index and constraints, and the new private `ManualRevision` table. There is **no data migration or automatic permission grant**. The current Render build/start guard must remain in place.

1. Run complete native CI, including real PostgreSQL migration consistency, finance permissions, registration settlement regressions and the isolated migration rehearsal. Verify the PR head and exact approved tree.
2. Obtain explicit owner release approval including schema application. Check health, current database identity and established backup/rollback readiness; never run a generic `manage.py migrate` against production.
3. Only after approval and merge, use the existing controlled, one-time Render build workflow on the exact approved merge commit. Temporarily set `DAWANA_FINANCE_LEDGER_APPROVAL=APPROVE-DAWANA-DIC-FINANCE-0002` and `DAWANA_FINANCE_LEDGER_RELEASE_COMMIT=<exact merge SHA>` following the existing secure configuration process. Do not change the Start Command, plan, host or credentials.
4. The one-time script verifies Render/commit/owner approval, verified TLS and production cluster identity, exact pending plan and pinned migration bytes. It acquires a transaction advisory lock and a short lock on only the finance entry table; fails on partial schema, unknown migrations or grant differences. It checks original entries by in-database digest (never emits the records), validates the new empty audit table, columns, indexes and constraints, and commits only when all checks pass. A deliberate failed build keeps the prior service live.
5. Remove both temporary variables immediately, whether successful or unsuccessful. Confirm schema readiness before ordinary deployment. Verify the exact backend revision and Cloudflare Pages revision after deploying; smoke test authorization and read-only totals without creating production financial transactions. If the candidate cannot deploy, keep/restore the prior application revision; the additive schema is backwards compatible. Never reverse schema after new financial records have been written.
6. Do not consider physical iPhone/official acceptance completed until independently confirmed. No live payment, finance or test record creation is authorized merely by releasing code.

Existing payment, booking, camp and competition records are not modified by this procedure. No credentials, additional services or billing upgrades are needed.
