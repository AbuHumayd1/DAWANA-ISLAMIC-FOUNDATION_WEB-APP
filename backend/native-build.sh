#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Build without production settings, credentials, connections or migrations.
cd backend
# Deliberately failed, owner-gated one-time schema application. This NEVER
# promotes the candidate; it preserves the currently live web service.
if [[ "${DAWANA_EXAM_PROGRAMME_APPROVAL:-}" == 'APPROVE-DAWANA-DIC2026-EXAM-PROGRAMME' ]]; then
  if ! python -B -m config.dic2026_exam_programme; then
    echo '[dic-exam-programme] STOP: migration unverified; old runtime retained.' >&2
    exit 1
  fi
  echo '[dic-exam-programme] APPLICATION VERIFIED: deliberately failing build; old runtime retained.' >&2
  exit 1
fi
if [[ "${DAWANA_FINANCE_LEDGER_APPROVAL:-}" == 'APPROVE-DAWANA-DIC-FINANCE-0002' ]]; then
  if ! python -B -m config.dic_finance_0002_migration; then
    echo '[dic-finance-0002] STOP: migration unverified; old runtime retained.' >&2
    exit 1
  fi
  echo '[dic-finance-0002] APPLICATION VERIFIED: deliberately failing build; old runtime retained.' >&2
  exit 1
fi
if [[ "${DAWANA_CAMP_LIBRARIES_APPROVAL:-}" == 'APPROVE-DAWANA-DIC-CAMP-LIBRARIES' ]]; then
  if ! python -B -m config.dic_camp_libraries_migrations; then
    echo '[dic-camp-libraries] STOP: migrations unverified; old runtime retained.' >&2
    exit 1
  fi
  echo '[dic-camp-libraries] APPLICATION VERIFIED: deliberately failing build; old runtime retained.' >&2
  exit 1
fi
if [[ "${DAWANA_CAMPER_RECOVERY_APPROVAL:-}" == 'APPROVE-DAWANA-DIC2026-CAMPER-RECOVERY-PERMISSION' ]]; then
  if ! python -B -m config.dic2026_camper_recovery_permission; then
    echo '[camper-recovery-permission] STOP: permission unverified; old runtime retained.' >&2
    exit 1
  fi
  echo '[camper-recovery-permission] APPLICATION VERIFIED: deliberately failing build; old runtime retained.' >&2
  exit 1
fi
if [[ "${DAWANA_PR143_APPROVAL:-}" == 'APPROVE-DAWANA-PR143-COMPETITIONS' ]]; then
  if ! python -B -m config.pr143_competition_migration; then
    echo '[pr143-competition] STOP: migration unverified; old runtime retained.' >&2
    exit 1
  fi
  echo '[pr143-competition] APPLICATION VERIFIED: deliberately failing build; old runtime retained.' >&2
  exit 1
fi
if [[ "${DAWANA_0051_APPROVAL:-}" == 'APPROVE-DAWANA-DIC2026-0051' ]]; then
  if ! python -B -m config.dic2026_0051_migration; then
    echo '[dic2026-0051] STOP: migration unverified; old runtime retained.' >&2
    exit 1
  fi
  echo '[dic2026-0051] APPLICATION VERIFIED: deliberately failing build; old runtime retained.' >&2
  exit 1
fi
if [[ "${DAWANA_0050_APPROVAL:-}" == 'APPROVE-DAWANA-DIC2026-0050' ]]; then
  if ! python -B -m config.dic2026_0050_migration; then
    echo '[dic2026-0050] STOP: migration unverified; old runtime retained.' >&2
    exit 1
  fi
  echo '[dic2026-0050] APPLICATION VERIFIED: deliberately failing build; old runtime retained.' >&2
  exit 1
fi
if [[ "${DAWANA_0048_APPROVAL:-}" == 'APPROVE-DAWANA-CAROUSELS-0048' ]]; then
  # Only the exact approved one-time build can apply 0048; this wrapper
  # intentionally fails after success so production remains on the prior code.
  exec bash media-0048-migration-apply-build.sh
fi
if [[ "${DAWANA_AFTERCAMP_0046_APPROVAL:-}" == 'APPROVE-DAWANA-AFTERCAMP-0046' ]]; then
  if ! python -B -m config.aftercamp_0046_apply; then
    echo '[aftercamp-0046] STOP: schema application not confirmed; old runtime retained.' >&2
    exit 1
  fi
  echo '[aftercamp-0046] Schema applied; deliberately failing build; old runtime retained.' >&2
  exit 1
fi
python -m config.runtime_requirements
DJANGO_SETTINGS_MODULE=config.settings.build python manage.py collectstatic --noinput
# A failed candidate build leaves the current healthy Render deployment running.
# This plans/inspects only. Never apply migrations from an ordinary build/start.
if [[ "${RENDER:-}" == 'true' ]]; then
  python -B -m config.deployment_schema_guard
fi
