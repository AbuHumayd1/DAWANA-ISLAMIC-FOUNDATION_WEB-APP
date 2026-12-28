from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [('dic', '0051_additionalcampattendee')]
    operations = [
        migrations.AlterModelOptions(name='campedition', options={
            'ordering': ('-year',), 'verbose_name': 'camp edition', 'verbose_name_plural': 'camp editions',
            'permissions': [
                ('can_edit_confirmed_dic_details', 'Can edit confirmed DIC edition details'),
                ('can_view_dic_operations', 'Can view DIC operations dashboard'),
                ('can_view_dic_finance', 'Can view DIC payment operations'),
                ('can_view_dic_contact_information', 'Can view DIC participant contact information'),
                ('can_export_dic_reports', 'Can export DIC registration reports'),
                ('can_export_dic_contact_information', 'Can export DIC contact information'),
                ('can_view_dic_audit', 'Can view DIC administrative audit events'),
                ('can_manage_registration_access', 'Can revoke DIC registration access'),
                ('can_recover_dic_camper_accounts', 'Can recover DIC camper accounts'),
            ],
        }),
    ]
