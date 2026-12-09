from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('dic', '0049_registrationticketnumber')]
    operations = [
        migrations.AlterField(model_name='timetableentry', name='audience',
            field=models.CharField(max_length=12, default='all', choices=[
                ('all', 'General camp'), ('talim', "Ta'lim"),
                ('tahdheeb', 'Tahdheeb (both groups)'), ('tahdheeb_l', 'Tahdheeb Lower'),
                ('tahdheeb_u', 'Tahdheeb Upper'), ('dawah', "Da'wah"), ('adults', 'Adults: 18+')])),
    ]
