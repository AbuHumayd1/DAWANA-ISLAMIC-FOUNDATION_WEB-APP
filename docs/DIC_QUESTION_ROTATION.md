# DIC question pool rotation

## Behaviour

Eligibility is always based on the current edition and approved bank. Quest official matches retain their existing class, 20-question 14-general/6-camp mix and tie-breaker rules; legacy configurable brackets retain their existing sizes. A complete seven-fixture tournament needs 98 general, 42 camp-material and at least seven tie-breaker questions. No question is repeated within an allocated tournament. On the first selection of an entirely unplayed fixture, the host/seat action under the existing event transaction refreshes unplayed general slots if the approved pool has expanded. The current fixture is never redrawn once a tile has been shown; completed fixture slices, all existing camp-material and tie slots, scores and historical results remain unchanged. Refresh happens in the normal selection path, not a production batch write or during polling. Approved pool counts are shown independently of the already allocated deck.

Quest and Kahoot track actual presentations, not merely allocations. An unseen question comes first, then least-used, then least-recently shown; equal priorities are randomized. Separate practice events do not affect official history. Unused historical allocations are eligible again; active event reservations and same-tournament exclusions remain protected. Reset/early-close preserves usage metadata. Existing events without the new timestamp metadata use their historical history, shown tile/index and creation timestamp as a conservative approximation; no historical results are rewritten.

Kahoot has five distinct pools: Open and one per academic class. Optional difficulty filter is applied within the selected pool. Classic and Sprint use the same selection routine. Ordinary games fall back to least-used questions only after insufficient unseen questions remain; ranked games require the host's explicit reuse choice before repeats, and reservations for other active games remain excluded. No question from another class is silently substituted. New games and authorised replays use the latest approved pool. The roster shows total approved, unused and currently available counts; active reservations may make the last figure smaller than the full pool. No audio, question content or account data is added to the repository.

## Isolated regression

`cd backend && python -m unittest dic_competitions.test_engine dic_competitions.test_quest_rotation_simulation dic_competitions.test_live_selection`

The synthetic rotation tests model all four expanded class pool sizes, 100 complete Quest games each, and 100 Kahoot games in each of five pools. Test data has no real camper data or question text. Native database acceptance tests exercise the protected API, legacy event refresh, reserved pool exclusion, difficulty, explicit reuse, reset archive and retired aptitude pack policy.

## Release safety

No migration, no bulk update of event records, no change to active sessions, no live load testing. Existing unplayed fixture refresh occurs when the next valid selection begins; there is no need to cancel/restart an ongoing game. Retired aptitude questions remain excluded. Physical device and projector smoke checks should occur during a safe break after an approved release.
