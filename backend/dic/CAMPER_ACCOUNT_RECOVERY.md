# DIC'26: in-person assisted camper account recovery

This adds a separate Operations tool. The existing superuser-only reviewed one-use
code and contact-based recovery remain available and unchanged. It does **not**
create another account, activate a disabled account, alter any booking, or change
payment or camper eligibility.

## Official workflow

1. Django Admin → Users → choose an active, staff (not superuser) official.
2. Assign **Can view DIC operations dashboard** (`dic.can_view_dic_operations`)
   and **Can recover DIC camper accounts** (`dic.can_recover_dic_camper_accounts`,
   attached to *camp edition*). Do not give the latter to all officials.
3. Open Operations → Registrations → Camper Account Recovery, or the dedicated Camp command centre shortcut. Search by full name, exact
   registration UUID/ticket reference or participant ID. Only active-edition,
   active non-revoked camper registrations are eligible; no contact data or
   usernames are returned by the search.
4. Confirm the correct identity and existing account owner/authorised guardian
   in person. A shared family booking password affects all linked bookings.
5. Retrieve username only, or generate a new random 16-character password.
   Copy the credentials directly and privately to the verified owner, then press
   Done. Never send to a public camp group or retain in a spreadsheet. This is
   a generated replacement password, not a time-limited token; it works with
   the existing login flow. The owner can change it through existing secure
   account recovery. Previous account and scoped booking sessions and old
   administrator transition codes are revoked. Existing passwords are never
   recoverable. The official's ID, selected booking and action are audited;
   credentials are not recorded in audit details.
6. If the booking has no active recoverable account, is archived/revoked, or
   relates to an official or administrator, use the existing administrator
   review workflow. Do not create duplicate accounts or reopen a booking.

## Controlled release (separate owner approval required)

Migration `dic.0052_camper_recovery_permission` is **state only**: it adds the
permission option to the CampEdition model. No application table, column,
index, camper record or grant is changed. The existing read-only deployment
schema guard blocks a normal Render build until the exact pending metadata
migration is recorded. Do not use unrestricted `manage.py migrate`, fake
migration, or modify ordinary release guards.

After all required CI jobs pass, verify the approved merge SHA and that the
existing Render service's PostgreSQL target is the established DAWANA
production database. For a separately authorised one-time permission apply,
use the existing Render build command with these temporary environment values:

- `DAWANA_CAMPER_RECOVERY_APPROVAL=APPROVE-DAWANA-DIC2026-CAMPER-RECOVERY-PERMISSION`
- `DAWANA_CAMPER_RECOVERY_RELEASE_COMMIT=<exact approved merge SHA>`

The exact-plan guard checks Render's candidate SHA, authenticated PostgreSQL
TLS/cluster identity and full migration graph, locks the transaction, checks the
pinned migration blob and permits only `AlterModelOptions` on CampEdition.
It records the migration; creates the **one permission row**, not user/group
assignments; verifies the target plan is empty and absence of grants. The build
then deliberately fails to retain the current healthy runtime. Verify the log
contains `0052_PERMISSION_ONLY_COMMITTED_NO_GRANTS`. If it does not, stop and
inspect privately. Remove both temporary variables immediately and confirm
that the existing normal read-only schema guard passes on the exact approved
normal deployment. Deploy the frontend only after backend verification. No
production camper account should be reset merely for smoke testing; use
non-mutating checks and actual authorised camp operations.

Grant the permission manually only to specifically designated officials. The
normal Staff permissions and superuser behaviour are preserved. To disable
assisted recovery, revoke the permission from designated officials; do not
reverse a password reset or migration. The existing administrator fallback
remains available.
