from django.db.models import Q

# This exact source label identifies the retired general aptitude pack.
APTITUDE_REFERENCE = 'Self-contained calculation or logic exercise'


def aptitude_question_filter():
    live_banks = Q(bank='live') | Q(bank__startswith='live:')
    return live_banks & Q(reference__iexact=APTITUDE_REFERENCE)
