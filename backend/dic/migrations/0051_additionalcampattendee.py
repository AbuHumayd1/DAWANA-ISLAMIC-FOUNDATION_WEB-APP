from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion

class Migration(migrations.Migration):
    dependencies = [('dic','0050_four_class_timetable_audiences'), migrations.swappable_dependency(settings.AUTH_USER_MODEL)]
    operations = [
        migrations.CreateModel(name='AdditionalCampAttendee',fields=[
            ('id',models.BigAutoField(auto_created=True,primary_key=True,serialize=False,verbose_name='ID')),
            ('name',models.CharField(max_length=200)),
            ('name_key',models.CharField(max_length=600,editable=False)),
            ('recorded_at',models.DateTimeField(auto_now_add=True)),
            ('voided_at',models.DateTimeField(null=True,blank=True)),
            ('edition',models.ForeignKey(on_delete=django.db.models.deletion.PROTECT,to='dic.campedition')),
            ('recorded_by',models.ForeignKey(on_delete=django.db.models.deletion.PROTECT,to=settings.AUTH_USER_MODEL)),
        ],options={'constraints':[models.UniqueConstraint(fields=('edition','name_key'),condition=models.Q(voided_at__isnull=True),name='dic_additional_attendee_active_name_unique')]}),
    ]
