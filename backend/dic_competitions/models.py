"""Competition records are isolated from housing, registration and general scoring."""
import uuid
from django.conf import settings
from django.db import models


class Question(models.Model):
    edition = models.ForeignKey('dic.CampEdition', on_delete=models.PROTECT)
    bank = models.CharField(max_length=120)
    prompt = models.TextField()
    options = models.JSONField()
    correct = models.PositiveSmallIntegerField()
    reference = models.CharField(max_length=300)
    subject = models.CharField(max_length=120, blank=True)
    difficulty = models.CharField(max_length=20, blank=True)
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT, related_name='+')
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name='+')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        permissions = [('manage_bank', 'Manage competition question banks'), ('approve_bank', 'Approve competition questions')]
        constraints = [models.CheckConstraint(condition=models.Q(correct__lte=3), name='competition_correct_index')]
        indexes = [models.Index(fields=['edition', 'bank'], name='competition_bank_idx')]


class Event(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    edition = models.ForeignKey('dic.CampEdition', on_delete=models.PROTECT)
    kind = models.CharField(max_length=8, choices=[('quest', 'DIC Quest'), ('live', 'DIC Live'), ('quran', 'Quran')])
    name = models.CharField(max_length=160)
    scheduled_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    state = models.JSONField(default=dict)
    version = models.PositiveIntegerField(default=0)
    pin = models.CharField(max_length=6, null=True, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        permissions = [('host_event', 'Host and manage competitions'), ('judge_event', 'Privately judge Quran competition'),
                       ('correct_event', 'Make audited competition corrections')]
        indexes = [models.Index(fields=['edition', 'kind'], name='competition_edition_idx')]


class Access(models.Model):
    event = models.ForeignKey(Event, on_delete=models.CASCADE)
    digest = models.CharField(max_length=64, unique=True)
    role = models.CharField(max_length=12)
    label = models.CharField(max_length=80, blank=True)
    seat = models.PositiveSmallIntegerField(null=True)
    match = models.PositiveSmallIntegerField(null=True)
    created_at = models.DateTimeField(auto_now_add=True)


class Audit(models.Model):
    event = models.ForeignKey(Event, on_delete=models.PROTECT)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT)
    action = models.CharField(max_length=50)
    details = models.JSONField(default=dict)
    created_at = models.DateTimeField(auto_now_add=True)
