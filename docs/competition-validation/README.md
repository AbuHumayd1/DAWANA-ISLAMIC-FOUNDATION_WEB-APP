# Competition Centre refinement validation — 19 December 2026

All checks used a fresh disposable PostgreSQL 16.2 database and synthetic fixtures, or mocked browser data for the initial theme checks. No hosted database, payments, deployment, or infrastructure was accessed. No schema changes are introduced.

## Actual results

- Frontend full suite: 459 / 459 passing (including four import parser tests).
- Frontend production build: passing with a placeholder HTTPS API origin; existing large-chunk warning remains.
- Competition PostgreSQL tests: 15 / 15 passing, including draft start/link denial, atomic bulk approval with confirmation, and unassigned judge read/write denial.
- Local Chromium fixture rendering: 390 and 1440 pixel viewports, light and dark; all four measured zero horizontal overflow in the Competition Centre. The screenshots show a synthetic creation form.
- Authenticated local Chromium against Django and PostgreSQL: official login, Quest host controls, token-authenticated 1920×1080 projector, contestant laptop tile selection and answer locking, host reveal and resolution, 393×852 audience PIN join, and private judging marks submission passed.
- Local 24-worker HTTP concurrency exercise against Django and PostgreSQL: 300 synthetic joins returned HTTP 201 in 1.80 s; 300 answer submissions returned HTTP 200 in 2.12 s, with 300 distinct players and 300 distinct persisted answers. The test simulated separate source addresses and used a 60-second answer window. This is not a hosted capacity guarantee; shared-NAT joining remains subject to the existing 180/minute IP throttle. Sustained simultaneous polling and network variability were not measured.
- Existing pure engine tests cover direct answers, stealing without early reveal, all seven matches, tie-breaks, timed answers, duplicate submissions, pause/resume, ranking and private marks.

## Remaining release gates

Complete the normal GitHub PostgreSQL and frontend acceptance workflows before considering a merge. Rehearse the entire real camp bracket and actual venue connectivity, including sustained simultaneous audience polling, projector visibility, mobile devices, and reconnection. No real questions, representatives, judging criteria, class-specific schedule assignments, or replacement time slots were invented.

Quest representatives can be managed while a draft is being prepared; once the tournament starts, existing active-match safeguards remain unchanged. The new workbook reader imports the first worksheet and accepts up to 200 draft questions at a time. Existing published Quran results remain locked, and corrections are audited before publication. Older Quran events with no explicit judge list continue to use the pre-existing permission policy.

No merge or production deployment is authorised by this branch.
