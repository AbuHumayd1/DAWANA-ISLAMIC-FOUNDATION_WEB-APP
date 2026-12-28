import uuid
from django.conf import settings
from django.db import models

class Category(models.Model):
    name = models.CharField(max_length=100, unique=True)
    active = models.BooleanField(default=True)
    def __str__(self):
        return self.name

class Presentation(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    edition = models.ForeignKey('dic.CampEdition', on_delete=models.PROTECT)
    programme = models.ForeignKey('dic.TimetableEntry', null=True, blank=True, on_delete=models.PROTECT)
    category = models.ForeignKey(Category, on_delete=models.PROTECT)
    title = models.CharField(max_length=180)
    speaker = models.CharField(max_length=150)
    session = models.CharField(max_length=150, blank=True)
    date = models.DateField()
    description = models.CharField(max_length=1000, blank=True)
    original = models.CharField(max_length=200)
    original_size = models.PositiveIntegerField()
    pdf = models.CharField(max_length=200, blank=True)
    pdf_size = models.PositiveIntegerField(default=0)
    cover = models.CharField(max_length=200, blank=True)
    cover_size = models.PositiveIntegerField(default=0)
    visibility = models.CharField(max_length=12, choices=[('public','Public'),('campers','Campers only'),('private','Private draft')], default='private')
    status = models.CharField(max_length=12, choices=[('draft','Draft'),('published','Published'),('archived','Archived')], default='draft')
    distribution_authorised = models.BooleanField(default=False)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    class Meta:
        ordering = ['-date','id']
        indexes = [models.Index(fields=['status','visibility','edition','date'])]
        permissions = [
            ('manage_presentation_drafts','Can upload and edit camp presentation drafts'),
            ('publish_presentations','Can publish and unpublish camp presentations'),
            ('archive_presentations','Can archive camp presentations'),
        ]

class PresentationAudit(models.Model):
    presentation = models.ForeignKey(Presentation, on_delete=models.PROTECT)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    action = models.CharField(max_length=30)
    created_at = models.DateTimeField(auto_now_add=True)
