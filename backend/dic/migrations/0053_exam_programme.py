from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        ("dic", "0052_camper_recovery_permission"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]
    operations = [
        migrations.CreateModel(
            name="ExamProgramme",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("papers", models.JSONField(default=list)),
                ("oral_components", models.JSONField(default=list)),
                ("version", models.PositiveIntegerField(default=1)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("group", models.OneToOneField(on_delete=django.db.models.deletion.PROTECT, to="dic.academicclass")),
            ],
            options={"default_permissions": ()},
        ),
        migrations.CreateModel(
            name="ExamProgrammeMark",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("marks", models.JSONField(default=dict)),
                ("history", models.JSONField(default=list)),
                ("released", models.JSONField(blank=True, null=True)),
                ("released_at", models.DateTimeField(blank=True, null=True)),
                ("released_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
                ("participant", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to="dic.participant")),
                ("programme", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="marks", to="dic.examprogramme")),
            ],
            options={"default_permissions": (), "constraints": [models.UniqueConstraint(fields=("programme", "participant"), name="dic_exam_programme_person")]},
        ),
    ]
