# DIC '26 Competition Centre — feature review

This feature is isolated from paid registration, house allocation, existing general
house scoring, Paystack and camper identities. Its database migration only adds
competition tables. It is disabled by default via `DIC_COMPETITIONS_ENABLED`.
Do not enable or migrate this in production before the owner's explicit approval.

## Programme configuration (WAT)

Use the latest programme timetable to schedule each event: provisional Quest
competition slots are 24, 26, 27, 29 and 30 December (17:00–18:30); provisional
Qur'an sessions are 24–30 December (21:00–22:00), with winners recognised on the
31st. Confirm any changes with the Programmes Director; event creation allows a
timezone-aware date within the edition rather than hardcoding a contested slot.

## Officer setup

Use existing Operations identities. Grant only the required new permissions
(`dic_competitions.host_event`, `judge_event`, `manage_bank`, `approve_bank`,
`correct_event`) in addition to existing Operations access. No permissions are
automatically granted to existing accounts. Host/judge/bank access is separated.
The owner must verify role assignments before rehearsals.

## Preparation

- In Competition Centre > Question studio, create or paste TSV drafts from a
  spreadsheet. Review and explicitly approve each question. Banks use exact
  existing class names, `tie:<class name>`, or `live`. Each row contains:
  bank, prompt, A, B, C, D, correct letter, source/reference, subject, difficulty.
  Approved items are immutable and used as snapshots. No AI-authored or unverified
  religious questions are silently published. The repository is public: do not commit
  real event questions or answer keys to Git. Use the private question studio instead.
- Create one eight-house tournament per class. Select one eligible, assigned
  camper for every active participant house. A shuffled single-elimination
  bracket (four quarterfinals, two semifinals, final) and numbered board persist.
  For 4 questions per match approve at least 28 main questions plus 7 class
  tie-breakers; prepare additional tie-breakers. Defaults (30s, 15s, +10, +5)
  are editable proposals, not rules ratified by the committee.
- Contestant laptop links are issued per match and rotate when reissued.
  Projector links are read-only bearer capabilities; rotate if disclosed.
  Use separate browsers/tabs on the internet. The games master confirms the
  requested number and starts the question and countdown; select an answer on
  the contestant laptop, wait for confirmation, and permit a steal if wrong
  or expired. Correct answers only become public on the reveal.
- Pause Quest before creating DIC Live. Show its independent PIN/QR lobby and
  start. Audience answers must reach the server before the deadline; points
  are server calculated and separate from house scoring. Finish Live, return
  to the Quest tournament, and resume. Nicknames only; 300-player provisional
  cap is not a load-test guarantee.
- For Qur'an, specify categories, private recitation prompts and criteria
  totalling 100. Set required judge count, select individual eligible campers,
  call each contestant, and have judges independently submit criteria. No
  results appear on the projector until the host publishes after all required
  marks. The host can apply authorised audited pre-publication corrections.
- Optional Quest audio accepts a local host-selected vocals-only recording.
  No music, recording, or autoplay is supplied. Keep Qur'an silent.

## Acceptance checklist before event use

1. Run existing full frontend and PostgreSQL acceptance workflow (all editions'
   data stays separate) and confirm migration drift check.
2. Verify the frontend and API in the existing test suite with synthetic campers
   and authorized roles; use the normal PR workflow, not a separate hosted service. Exercise host, both seats and projector on distinct
   devices, disconnections, repeated answers, lost responses, timer expiration,
   tie-breaks and full bracket, then rehearse the audience game at expected
   attendance and network conditions. The default 300 cap is not a verified
   concurrency or latency claim.
3. Confirm judges do not see each other's marks, projector does not expose
   answers/prompts, and corrections require a reason and special permission.
4. Confirm the existing programme team approves actual questions, final judging
   categories and points before enablement.
5. After owner approval, follow the existing reviewed production migration and
   deployment procedure; the additive competition migration remains subject to
   the existing approval, backup, target identity and schema readiness checks.
   Enable the competition flag and assign official permissions only after the
   approved schema is deployed. No new infrastructure is needed.
