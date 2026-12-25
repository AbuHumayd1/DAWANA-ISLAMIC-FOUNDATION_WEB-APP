# DIC’26 routine activity scoring (approved daily policy)

This edition-specific change makes routine awards easy for officials to observe during normal camp activities. It adds no new monitoring forms, infrastructure, database models, migrations or permission grants.

## Current daily categories
| Code | Category | Points |
|---|---|---:|
| D26I01 | Qur’an Consistency | 5 |
| D26I02 | Academic Excellence | 5 |
| D26I03 | Front-Row Consistency | 5 |
| D26I04 | Exemplary Character (Akhlaaq) | 5 |
| D26H01 | Cleanest House | 10 |
| D26H02 | Most Organised House | 10 |
| D26H03 | Most Punctual House | 10 |
| D26H04 | Most Disciplined House | 10 |

Individual activity points credit the camper and their allocated house exactly once through the existing ledger. Each camper can receive each award once per Africa/Lagos camp date; only one house can receive each house category on that date. Officials may leave a category unawarded. Observe conduct while considering age, health and accessibility needs.

Operations → Individual Scoring / House Scoring: choose date, activity and eligible camper(s) or house, optionally enter a short remark, then Confirm award. Up to 50 campers in a batch, written atomically. Daily summary refreshes in visible tabs, rechecks on focus and returns only a version token when unchanged. Reversed entries remain in History, but their active award entitlement is released. Retry of a reversed submission still returns its original receipt. Only the existing correction permission may record direct positive non-routine house adjustments; ordinary recording officials can record the fixed daily awards and authorised deductions. No permission grants are made. Official Competition Centre scoring and publication are separate, unchanged.

Previously credited entries keep their original values, timing, identities, and house allocations. No recalculation, deletion, or historical category rewrite. The former once-per-edition 10-point Qur'an consistency milestone remains distinct from the new 5-point daily award. New routine submissions cannot use any of the retired codes below. The four existing manually verified competition-result awards remain available separately under Verified competition results, retaining their original points, result-reference and highest-mark/tie rules. Official competition result ledgers and specifically authorised non-routine adjustments remain available.

## Retired legacy catalogue (new routine awards blocked)
| Code | Former activity | Historic points |
|---|---|---:|
| SAL01 | Arrival before adhān | 3 |
| SAL02 | Arrival after adhān but before iqāmah | 2 |
| SAL03 | Congregational ṣalāh | 2 |
| SAL04 | Sunnah Rawātib | 2 |
| SAL05 | Ṣalāt al-Ḍuḥā | 3 |
| SAL06 | Tahajjud | 5 |
| SAL07 | Witr | 3 |
| ADH01 | Morning Adhkār | 3 |
| ADH02 | Evening Adhkār | 3 |
| ADH03 | Post-ṣalāh Adhkār | 2 |
| ADH04 | Before-sleep Adhkār | 2 |
| ADH05 | Memorising a new Duʿāʾ | 5 |
| QUR01 | Daily Qur'ān recitation | 3 |
| QUR02 | Memorising new āyāt | 5 |
| QUR03 | Memorising a Ḥadīth | 5 |
| QUR04 | Arriving early for lessons | 2 |
| QUR05 | Completing Islamic reading tasks | 5 |
| SRV01 | Sweeping the masjid | 5 |
| SRV02 | Mopping the masjid | 5 |
| SRV03 | Cleaning the ablution area | 5 |
| SRV04 | Arranging prayer mats | 3 |
| SRV05 | Picking up litter | 2 |
| SRV06 | Cleaning the camp environment | 5 |
| SRV07 | Cleaning the dining area | 3 |
| SRV08 | Cleaning the dormitory | 3 |
| CHR01 | Helping younger campers | 3 |
| CHR02 | Assisting a sick camper | 5 |
| CHR03 | Returning lost property | 5 |
| CHR04 | Demonstrating exceptional honesty | 5 |
| CHR05 | Helping a struggling camper | 3 |
| CHR06 | Volunteering for useful tasks | 3 |
| CHR07 | Demonstrating outstanding manners | 5 |
| MIL01 | Tahajjud consistency | 10 |
| MIL02 | Adhkār consistency | 10 |
| MIL03 | Qur'ān consistency | 10 |
| MIL04 | Duʿāʾ memorisation milestone | 10 |
| MIL05 | Reading challenge milestone | 10 |
| MIL06 | Community service milestone | 10 |
| HSP01 | Tahajjud participation | 15 |
| HSP02 | Morning Adhkār participation | 10 |
| HSP03 | Evening Adhkār participation | 10 |
| HSP04 | Qur'ān recitation participation | 10 |
| HSP05 | Prayer punctuality challenge | 15 |
| HSP06 | House Duʿāʾ memorisation | 15 |
| HSP07 | Class and Camp Lectures Attendance | 15 |
| HCL01 | Cleanest dormitory | 15 |
| HCL02 | Best-maintained house surroundings | 10 |
| HCL03 | Collective masjid sanitation | 15 |
| HCL04 | Cleanest assigned dining area | 10 |
| HCL05 | House environmental clean-up | 15 |
| HCL06 | Best house organisation and tidiness | 10 |

## Preserved verified competition result awards (not daily activities)
| Code | Competition | Points |
|---|---|---:|
| HKN01 | Qur'ān memorisation challenge | 20 |
| HKN02 | Ḥadīth memorisation challenge | 20 |
| HKN03 | Sīrah challenge | 20 |
| HKN04 | Islamic presentation challenge | 15 |

## Release and rollback
No schema or data migration is required. Keep the existing database and historical ledger. Deploy only after exact-head checks and owner approval. If rollback is necessary, restore the prior frontend and backend together; historical D26 daily awards are ordinary immutable ledger entries and remain visible, including corrections. A rollback restores the old award selector and is therefore not suitable for continued routine scoring under the new policy; pause new activity awards until corrected. Never delete awards or modify historical scores to roll back.

Physical campsite acceptance: test two ordinary scoring accounts on actual devices, award only after the official verifies the conduct, and confirm the daily view. Use isolated synthetic tests for concurrency, duplicate/retry, reversal/replacement and boundary cases; no production load tests or test awards.
