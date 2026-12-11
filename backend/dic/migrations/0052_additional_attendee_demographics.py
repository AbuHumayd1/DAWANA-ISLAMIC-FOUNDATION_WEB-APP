from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('dic', '0051_additionalcampattendee')]
    operations = [
        migrations.AddField(model_name='additionalcampattendee', name='gender',
            field=models.CharField(max_length=12, default='unknown', choices=[('unknown','Not recorded'),('male','Male'),('female','Female')])),
        migrations.AddField(model_name='additionalcampattendee', name='age_group',
            field=models.CharField(max_length=12, default='unknown', choices=[('unknown','Not recorded'),('adult','Adult'),('child','Child')])),
        migrations.AddField(model_name='additionalcampattendee', name='attendee_category',
            field=models.CharField(max_length=24, default='unknown', choices=[('unknown','Not recorded'),('visitor','Visitor'),('lecturer','Lecturer'),('official','Official'),('unregistered_camper','Unregistered camper'),('other','Other')])),
    ]
