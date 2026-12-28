"""Add manual-ledger allocations, safe retries and private revision history.

No data migration. Historical drafts, approvals, payment evidence and existing
financial entries retain their original status, amounts and identifiers.
"""
from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion as deletion


class Migration(migrations.Migration):
    dependencies = [
        ('dic_finance', '0001_initial'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name='entry', name='funding_income',
            field=models.ForeignKey('dic_finance.entry', null=True, blank=True, on_delete=deletion.PROTECT,
                                    related_name='funded_expenses'),
        ),
        migrations.AddField(
            model_name='entry', name='source_category',
            field=models.CharField(blank=True, max_length=12, choices=[
                ('donation', 'Donation'), ('sponsorship', 'Sponsorship'), ('other', 'Other income')]),
        ),
        migrations.AddField(
            model_name='entry', name='recording_request_id',
            field=models.UUIDField(null=True, blank=True, editable=False),
        ),
        migrations.AddField(
            model_name='entry', name='recording_digest',
            field=models.CharField(max_length=64, blank=True, editable=False),
        ),
        migrations.AddField(
            model_name='entry', name='deleted_at',
            field=models.DateTimeField(null=True, blank=True, editable=False),
        ),
        migrations.AddField(
            model_name='entry', name='deleted_by',
            field=models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True,
                                    on_delete=deletion.PROTECT, related_name='+', editable=False),
        ),
        migrations.AddIndex(
            model_name='entry',
            index=models.Index(fields=['edition', 'recording_request_id'], name='finance_entry_request_idx'),
        ),
        migrations.AddConstraint(
            model_name='entry', constraint=models.CheckConstraint(
                condition=models.Q(source_category__in=['', 'donation', 'sponsorship', 'other']),
                name='finance_entry_source_category'),
        ),
        migrations.AddConstraint(
            model_name='entry', constraint=models.CheckConstraint(
                condition=models.Q(deleted_at__isnull=True, deleted_by__isnull=True) |
                models.Q(deleted_at__isnull=False, deleted_by__isnull=False, status='reversed'),
                name='finance_entry_void_state'),
        ),
        migrations.AddConstraint(
            model_name='entry', constraint=models.CheckConstraint(
                condition=models.Q(recording_request_id__isnull=True, recording_digest='') |
                (models.Q(recording_request_id__isnull=False) & ~models.Q(recording_digest='')),
                name='finance_entry_recording_key'),
        ),
        migrations.AddConstraint(
            model_name='entry', constraint=models.CheckConstraint(
                condition=models.Q(funding_income__isnull=True) | ~models.Q(funding_income=models.F('id')),
                name='finance_no_self_allocation'),
        ),
        migrations.CreateModel(
            name='ManualRevision',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('entry', models.ForeignKey('dic_finance.entry', on_delete=deletion.PROTECT,
                                            related_name='manual_revisions')),
                ('actor', models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=deletion.PROTECT, related_name='+')),
                ('action', models.CharField(max_length=20, choices=[(s, s.title()) for s in ('record', 'edit', 'delete')])),
                ('version', models.PositiveIntegerField()),
                ('before', models.JSONField(default=dict, blank=True)),
                ('after', models.JSONField(default=dict, blank=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
            ],
            options={
                'default_permissions': (),
                'constraints': [
                    models.UniqueConstraint(fields=['entry', 'version'], name='finance_manual_revision_unique'),
                    models.CheckConstraint(condition=models.Q(action__in=['record', 'edit', 'delete']),
                                           name='finance_manual_revision_action'),
                ],
            },
        ),
    ]
