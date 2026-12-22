from datetime import date
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase

from dic.models import CampEdition

from .kahoot_bank import APTITUDE_REFERENCE
from .models import Event, Question
from .views import kahoot_availability, questions


class KahootBankCleanupTests(TestCase):
    def test_retired_pack_is_excluded_and_can_be_deleted_without_touching_results(self):
        edition = CampEdition.objects.create(name='Kahoot bank test', year=2091,
            camp_start_date=date(2091, 12, 23), camp_end_date=date(2091, 12, 28))
        user = get_user_model().objects.create_user('bank-reviewer')
        defaults = dict(edition=edition, options=['A', 'B', 'C', 'D'], correct=0,
                        approved_by=user, created_by=user)
        aptitude = Question.objects.create(**defaults, bank='live', prompt='Calculate a percentage',
                                           reference=APTITUDE_REFERENCE)
        quran = Question.objects.create(**defaults, bank='live', prompt='Qur’an question',
                                        reference='Qur’an reference')
        outside_kahoot = Question.objects.create(**defaults, bank='tie', prompt='Separate bank question',
                                                 reference=APTITUDE_REFERENCE)
        snapshot = {'phase': 'lobby', 'bank': [{'id': aptitude.pk, 'prompt': aptitude.prompt}]}
        game = Event.objects.create(edition=edition, kind='live', name='Existing game',
                                    created_by=user, state=snapshot)
        self.assertEqual([row['id'] for row in questions(edition, 'live')], [quran.pk])
        self.assertEqual(kahoot_availability(edition), {'live': 1})
        call_command('remove_dic_kahoot_aptitude', edition=edition.pk, stdout=StringIO())
        self.assertTrue(Question.objects.filter(pk=aptitude.pk).exists())
        with self.assertRaises(CommandError):
            call_command('remove_dic_kahoot_aptitude', edition=edition.pk, apply=True, stdout=StringIO())
        snapshot.update(phase='finished', history=[{'score': 17}])
        Event.objects.filter(pk=game.pk).update(state=snapshot)
        for _ in range(2):
            call_command('remove_dic_kahoot_aptitude', edition=edition.pk, apply=True, stdout=StringIO())
        self.assertFalse(Question.objects.filter(pk=aptitude.pk).exists())
        self.assertEqual(Question.objects.filter(pk__in=[quran.pk, outside_kahoot.pk]).count(), 2)
        game.refresh_from_db()
        self.assertEqual(game.state, snapshot)
