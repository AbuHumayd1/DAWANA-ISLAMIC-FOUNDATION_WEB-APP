from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [('dic', '0048_studio_carousels')]
    operations = [
        migrations.CreateModel(
            name='RegistrationTicketNumber',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('number', models.PositiveIntegerField()),
                ('edition', models.ForeignKey(to='dic.campedition', on_delete=django.db.models.deletion.PROTECT)),
                ('item', models.OneToOneField(to='dic.registrationorderitem', on_delete=django.db.models.deletion.PROTECT, related_name='public_ticket_number')),
            ],
            options={'constraints': [
                models.UniqueConstraint(fields=('edition', 'number'), name='dic_ticket_edition_number_unique'),
                models.CheckConstraint(condition=models.Q(number__gte=1), name='dic_ticket_number_positive'),
            ]},
        ),
    ]
