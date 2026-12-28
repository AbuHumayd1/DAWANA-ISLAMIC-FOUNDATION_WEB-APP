import uuid
from django.db import models
from django.core.validators import MinValueValidator, MaxValueValidator

def formats(): return ['document','handwritten','audio']
def criteria(): return ['Relevance to gratitude','Depth of reflection','Clarity of expression','Originality','Overall presentation']

class Competition(models.Model):
    edition = models.OneToOneField('dic.CampEdition',on_delete=models.PROTECT)
    opened = models.BooleanField(default=False)
    deadline = models.DateTimeField(null=True,blank=True)
    instructions = models.TextField(default='Reflect on Allah’s blessings. Share an ordinary or meaningful story of gratitude. You do not need to disclose personal hardship or sensitive information.')
    formats = models.JSONField(default=formats)
    max_mb = models.PositiveSmallIntegerField(default=15,validators=[MinValueValidator(1),MaxValueValidator(25)])
    max_entry_mb = models.PositiveSmallIntegerField(default=50,validators=[MinValueValidator(1),MaxValueValidator(100)])
    max_edition_mb = models.PositiveSmallIntegerField(default=500,validators=[MinValueValidator(1),MaxValueValidator(1024)])
    max_pages = models.PositiveSmallIntegerField(default=10,validators=[MinValueValidator(1),MaxValueValidator(15)])
    max_audio_seconds = models.PositiveIntegerField(default=600,validators=[MinValueValidator(1),MaxValueValidator(1800)])
    max_entries = models.PositiveSmallIntegerField(default=1,validators=[MinValueValidator(1),MaxValueValidator(3)])
    replace = models.BooleanField(default=True)
    criteria = models.JSONField(default=criteria)
    rankings_by_class = models.BooleanField(default=False)
    retention_days = models.PositiveSmallIntegerField(default=90,validators=[MinValueValidator(1),MaxValueValidator(365)])

class Entry(models.Model):
    id = models.UUIDField(primary_key=True,default=uuid.uuid4,editable=False)
    competition = models.ForeignKey(Competition,on_delete=models.PROTECT)
    enrollment = models.ForeignKey('dic.CampEnrollment',on_delete=models.PROTECT)
    request_id = models.UUIDField()
    title = models.CharField(max_length=160)
    format = models.CharField(max_length=16)
    participant_name = models.CharField(max_length=250)
    number = models.CharField(max_length=32)
    house = models.CharField(max_length=150,blank=True)
    academic_class = models.CharField(max_length=120,blank=True)
    status = models.CharField(max_length=16,default='draft')
    review_status = models.CharField(max_length=16,default='new')
    review_notes = models.TextField(blank=True)
    scores = models.JSONField(default=dict)
    created_at = models.DateTimeField(auto_now_add=True)
    submitted_at = models.DateTimeField(null=True,blank=True)
    withdrawn_at = models.DateTimeField(null=True,blank=True)
    class Meta:
        constraints = [models.UniqueConstraint(fields=['enrollment','request_id'],name='gratitude_entry_request_unique')]
        indexes = [models.Index(fields=['competition','status','submitted_at'])]

class Asset(models.Model):
    id = models.UUIDField(primary_key=True,default=uuid.uuid4,editable=False)
    entry = models.ForeignKey(Entry,on_delete=models.CASCADE,related_name='assets')
    request_id = models.UUIDField()
    key = models.CharField(max_length=150,unique=True)
    original_key = models.CharField(max_length=150,blank=True)
    original_name = models.CharField(max_length=180,blank=True)
    original_size = models.PositiveIntegerField(default=0)
    filename = models.CharField(max_length=180)
    mime = models.CharField(max_length=100)
    size = models.PositiveIntegerField()
    position = models.PositiveSmallIntegerField(default=0)
    digest = models.CharField(max_length=64)
    class Meta:
        constraints = [models.UniqueConstraint(fields=['entry','request_id'],name='gratitude_asset_request_unique')]
        ordering = ['position','id']

class Audit(models.Model):
    # No story titles, scores, filenames, notes or private content in shared audit logs.
    entry = models.ForeignKey(Entry,null=True,on_delete=models.SET_NULL)
    action = models.CharField(max_length=32)
    created_at = models.DateTimeField(auto_now_add=True)
