import uuid
import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True
    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ('dic', '0051_additionalcampattendee'),
    ]
    operations = [
        migrations.CreateModel(name='Question', fields=[
            ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
            ('bank', models.CharField(max_length=120)), ('prompt', models.TextField()),
            ('options', models.JSONField()), ('correct', models.PositiveSmallIntegerField()),
            ('reference', models.CharField(max_length=300)), ('subject', models.CharField(blank=True, max_length=120)),
            ('difficulty', models.CharField(blank=True, max_length=20)), ('created_at', models.DateTimeField(auto_now_add=True)),
            ('edition', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to='dic.campedition')),
            ('approved_by', models.ForeignKey(null=True, on_delete=django.db.models.deletion.PROTECT, related_name='+', to=settings.AUTH_USER_MODEL)),
            ('created_by', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='+', to=settings.AUTH_USER_MODEL)),
        ], options={'permissions': [('manage_bank', 'Manage competition question banks'), ('approve_bank', 'Approve competition questions')]}),
        migrations.AddConstraint(model_name='question', constraint=models.CheckConstraint(condition=models.Q(correct__lte=3), name='competition_correct_index')),
        migrations.AddIndex(model_name='question', index=models.Index(fields=['edition', 'bank'], name='competition_bank_idx')),
        migrations.CreateModel(name='Event', fields=[
            ('id', models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
            ('kind', models.CharField(choices=[('quest', 'DIC Quest'), ('live', 'DIC Live'), ('quran', 'Quran')], max_length=8)),
            ('name', models.CharField(max_length=160)), ('scheduled_at', models.DateTimeField(blank=True, null=True)),
            ('state', models.JSONField(default=dict)), ('version', models.PositiveIntegerField(default=0)),
            ('pin', models.CharField(max_length=6, null=True, unique=True)), ('created_at', models.DateTimeField(auto_now_add=True)),
            ('edition', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to='dic.campedition')),
            ('created_by', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
        ], options={'permissions': [('host_event', 'Host and manage competitions'), ('judge_event', 'Privately judge Quran competition'), ('correct_event', 'Make audited competition corrections')]}),
        migrations.AddIndex(model_name='event', index=models.Index(fields=['edition', 'kind'], name='competition_edition_idx')),
        migrations.CreateModel(name='Access', fields=[
            ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
            ('digest', models.CharField(max_length=64, unique=True)), ('role', models.CharField(max_length=12)),
            ('label', models.CharField(blank=True, max_length=80)), ('seat', models.PositiveSmallIntegerField(null=True)),
            ('match', models.PositiveSmallIntegerField(null=True)), ('created_at', models.DateTimeField(auto_now_add=True)),
            ('event', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, to='dic_competitions.event')),
        ]),
        migrations.CreateModel(name='Audit', fields=[
            ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
            ('action', models.CharField(max_length=50)), ('details', models.JSONField(default=dict)),
            ('created_at', models.DateTimeField(auto_now_add=True)),
            ('actor', models.ForeignKey(null=True, on_delete=django.db.models.deletion.PROTECT, to=settings.AUTH_USER_MODEL)),
            ('event', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, to='dic_competitions.event')),
        ]),
    ]
