"""DIC-only assessment programmes; never write back to Madaar grades."""
from django.conf import settings
from django.db import models


class ExamProgramme(models.Model):
    group = models.OneToOneField("dic.AcademicClass", on_delete=models.PROTECT)
    papers = models.JSONField(default=list)
    oral_components = models.JSONField(default=list)
    version = models.PositiveIntegerField(default=1)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        default_permissions = ()


class ExamProgrammeMark(models.Model):
    programme = models.ForeignKey(ExamProgramme, on_delete=models.PROTECT, related_name="marks")
    participant = models.ForeignKey("dic.Participant", on_delete=models.PROTECT)
    marks = models.JSONField(default=dict)
    history = models.JSONField(default=list)
    # The released result is a snapshot, not a computation against mutable grades.
    released = models.JSONField(null=True, blank=True)
    released_at = models.DateTimeField(null=True, blank=True)
    released_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.PROTECT)

    class Meta:
        default_permissions = ()
        constraints = [models.UniqueConstraint(fields=("programme", "participant"), name="dic_exam_programme_person")]
