from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from dic.models import CampEdition
from dic_competitions.kahoot_bank import aptitude_question_filter
from dic_competitions.models import Event, Question


class Command(BaseCommand):
    help = 'Remove the retired general aptitude pack from an explicit DIC edition.'

    def add_arguments(self, parser):
        parser.add_argument('--edition', type=int, required=True)
        parser.add_argument('--apply', action='store_true', help='Delete the matching bank rows.')

    @transaction.atomic
    def handle(self, *args, edition, apply, **options):
        try:
            CampEdition.objects.select_for_update().get(pk=edition)
        except CampEdition.DoesNotExist:
            raise CommandError('The specified camp edition does not exist.') from None

        questions = Question.objects.filter(aptitude_question_filter(), edition_id=edition)
        question_ids = set(questions.values_list('id', flat=True))
        if not apply or not question_ids:
            self.stdout.write(f'{len(question_ids)} aptitude questions found in edition {edition}.')
            return

        unfinished = Event.objects.filter(edition_id=edition, kind='live').exclude(state__phase='finished')
        for state in unfinished.select_for_update().values_list('state', flat=True):
            if any(q.get('id') in question_ids for q in state.get('bank', [])):
                raise CommandError('Close the unfinished affected Kahoot session before removing its questions.')

        deleted, _ = questions.delete()
        self.stdout.write(f'Removed {deleted} aptitude questions from edition {edition}.')
