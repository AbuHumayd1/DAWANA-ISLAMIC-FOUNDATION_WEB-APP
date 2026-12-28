from django.db import migrations

def seed(apps,schema_editor):
    Category=apps.get_model('dic_presentations','Category')
    for name in ('Theme lectures','Islamic studies','Technology and finance','Health and wellness','Sisters’ Symposium','Workshops','Career and personal development','Other educational programmes'):
        Category.objects.get_or_create(name=name)

class Migration(migrations.Migration):
    dependencies=[('dic_presentations','0001_initial')]
    operations=[migrations.RunPython(seed,migrations.RunPython.noop)]
