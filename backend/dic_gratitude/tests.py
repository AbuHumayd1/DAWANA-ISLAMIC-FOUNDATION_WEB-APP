from datetime import timedelta
from unittest.mock import patch
from tempfile import TemporaryDirectory
from io import BytesIO
import uuid
from django.contrib.auth import get_user_model
from django.contrib import admin
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, TestCase, Client, override_settings
from django.utils import timezone
from django.urls import reverse
from PIL import Image
from rest_framework.exceptions import ValidationError
from dic.test_participant_portal import PortalFixtures, TEST_DELIVERY
from .access import is_owner
from .models import Competition,Entry,Asset
from .files import validate, storage

class FilePolicyTests(SimpleTestCase):
    def test_file_mismatch_is_rejected(self):
        for name,kind in [('fake.pdf','document'),('fake.docx','document'),('fake.jpg','handwritten'),('fake.mp3','audio')]:
            with self.subTest(name=name), self.assertRaises(ValidationError):
                validate(SimpleUploadedFile(name,b'<script>invalid</script>'),kind,Competition())
    def test_image_is_reencoded(self):
        data=BytesIO();Image.new('RGB',(40,30),'white').save(data,format='PNG')
        result,mime,name,digest=validate(SimpleUploadedFile('private.png',data.getvalue()),'handwritten',Competition())
        self.assertEqual((mime,name),('image/jpeg','story.jpg'))
        self.assertEqual(len(digest),64)
        self.assertEqual(Image.open(BytesIO(result)).size,(40,30))
    def test_real_docx_heic_and_audio(self):
        from docx import Document
        from pillow_heif import register_heif_opener
        import wave, shutil
        doc=Document();doc.add_paragraph('Synthetic gratitude');buf=BytesIO();doc.save(buf)
        self.assertEqual(validate(SimpleUploadedFile('story.docx',buf.getvalue()),'document',Competition())[1],
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        register_heif_opener()
        buf=BytesIO();Image.new('RGB',(40,32),'white').save(buf,format='HEIF')
        self.assertEqual(validate(SimpleUploadedFile('page.heic',buf.getvalue()),'handwritten',Competition())[1],'image/jpeg')
        if not shutil.which('ffprobe'):self.fail('ffprobe is required in the isolated acceptance job')
        buf=BytesIO()
        with wave.open(buf,'wb') as recording:
            recording.setnchannels(1);recording.setsampwidth(2);recording.setframerate(8000)
            recording.writeframes(b'\x00\x00'*800)
        self.assertEqual(validate(SimpleUploadedFile('story.wav',buf.getvalue()),'audio',Competition())[1],'audio/wav')
    def test_key_is_namespace_confined(self):
        for key in ['../gratitude/a','gratitude/../x','media/'+'a'*32,'https://r2/foo']:
            with self.assertRaises(ValueError):storage.assert_key(key)

@override_settings(**TEST_DELIVERY)
class GratitudeIntegrationTests(PortalFixtures,TestCase):
    def setUp(self):
        super().setUp()
        self.owner=get_user_model().objects.create_user(username='synthetic-owner',is_staff=True,is_superuser=True)
        self.other=get_user_model().objects.create_user(username='other-superuser',is_staff=True,is_superuser=True)
        self.tmp=TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        settings=override_settings(DIC_GRATITUDE_OWNER_ID=str(self.owner.pk),DIC_GRATITUDE_STORAGE_VERIFIED=True,DEBUG=True,DIC_MEMORY_STORAGE='local',DIC_MEMORY_LOCAL_ROOT=self.tmp.name)
        settings.enable();self.addCleanup(settings.disable)
        self.edition.year=2026;self.edition.save(update_fields=['year'])
        self.config=Competition.objects.create(edition=self.edition,opened=True,deadline=timezone.now()+timedelta(days=1))
    def test_other_superuser_and_staff_cannot_read_or_reset_owner(self):
        path='/api/v1/dic/operations/gratitude/'
        other_roles=[get_user_model().objects.create_user(username='role-'+str(i),is_staff=True) for i in range(6)]
        from django.contrib.auth.models import Permission
        for user in other_roles:
            user.user_permissions.add(*Permission.objects.filter(codename__in=['can_view_dic_operations','host_event','judge_event','can_manage_dic_ids','view_campphotograph','manage_dic_classes']))
        for user in [self.other,self.id_manager,*other_roles]:
            client=Client();client.force_login(user)
            self.assertEqual(client.get(path).status_code,403)
            self.assertEqual(client.post(path,{'opened':False}).status_code,403)
        self.assertEqual(Client().get(path).status_code,403)
        client=Client();client.force_login(self.other)
        self.assertEqual(client.get('/admin/accounts/user/'+str(self.owner.pk)+'/password/').status_code,403)
        self.assertEqual(client.get(reverse('admin:accounts_user_delete',args=[self.owner.pk])).status_code,403)
        from types import SimpleNamespace
        from django.core.exceptions import PermissionDenied
        officer=admin.site._registry[get_user_model()]
        with self.assertRaises(PermissionDenied):
            officer.save_model(SimpleNamespace(user=self.other),self.owner,None,True)
        client.force_login(self.owner);self.assertEqual(client.get(path).status_code,200)
        with override_settings(DIC_GRATITUDE_OWNER_ID=''):self.assertEqual(client.get(path).status_code,403)
    def test_camper_upload_submit_repeat_and_withdraw(self):
        client,_=self.login()
        base='/api/v1/dic/participant/gratitude/'
        qs='?item='+str(self.item.pk)
        body={'title':'My gratitude','format':'document','request_id':str(uuid.uuid4())}
        def post(path,data):return client.post(base+path+qs,data,content_type='application/json',HTTP_X_CSRFTOKEN=self.csrf(client))
        listing=client.get(base+qs);self.assertEqual(listing.status_code,200,listing.content)
        created=post('',body);self.assertEqual(created.status_code,201,created.content)
        entry=created.json()['id'];self.assertEqual(post('',body).json()['id'],entry)
        from pypdf import PdfWriter
        pdf=BytesIO();writer=PdfWriter();writer.add_blank_page(width=100,height=100);writer.write(pdf)
        uploaded=client.post(base+entry+'/'+qs,{'action':'upload','request_id':str(uuid.uuid4()),'file':SimpleUploadedFile('story.pdf',pdf.getvalue())},HTTP_X_CSRFTOKEN=self.csrf(client))
        self.assertEqual(uploaded.status_code,200,uploaded.content)
        asset=uploaded.json()['files'][0]['id']
        for _ in range(2):self.assertEqual(post(entry+'/',{'action':'submit'}).json()['status'],'submitted')
        self.assertEqual(Entry.objects.count(),1);self.assertEqual(Asset.objects.count(),1)
        owner=Client();owner.force_login(self.owner)
        result=owner.get('/api/v1/dic/operations/gratitude/');self.assertEqual(result.json()['counts']['total'],1)
        self.assertIn('no-store',owner.get('/api/v1/dic/operations/gratitude/'+entry+'/files/'+asset+'/')['Cache-Control'])
        review=owner.post('/api/v1/dic/operations/gratitude/'+entry+'/',{'review_status':'winner','review_notes':'Synthetic private note','scores':{self.config.criteria[0]:15}},content_type='application/json')
        self.assertEqual(review.status_code,200,review.content)
        self.assertNotIn('Synthetic private note',str(client.get(base+qs).json()))
        self.assertIn('Rank',owner.get('/api/v1/dic/operations/gratitude/?export=csv').content.decode())
        second_item=self.paid_order.items.exclude(pk=self.item.pk).first()
        self.assertEqual(client.get(base+entry+'/files/'+asset+'/?item='+str(second_item.pk)).status_code,404)
        forbidden=client.get(base+entry+'/files/'+asset+'/?item='+str(self.unpaid_order.items.first().pk));self.assertEqual(forbidden.status_code,403)
        self.assertEqual(post(entry+'/',{'action':'withdraw'}).status_code,200)
        self.assertEqual(owner.get('/api/v1/dic/operations/gratitude/'+entry+'/files/'+asset+'/').status_code,404)
    def test_ordered_pages_original_and_closed_deadline(self):
        client,_=self.login()
        base='/api/v1/dic/participant/gratitude/'
        qs='?item='+str(self.item.pk)
        def post(path,data):return client.post(base+path+qs,data,content_type='application/json',HTTP_X_CSRFTOKEN=self.csrf(client))
        entry=post('',{'title':'Pages','format':'handwritten','request_id':str(uuid.uuid4())}).json()['id']
        originals={}
        for colour in ('white','blue'):
            buf=BytesIO();Image.new('RGB',(40,30),colour).save(buf,format='PNG')
            response=client.post(base+entry+'/'+qs,{'action':'upload','request_id':str(uuid.uuid4()),'file':SimpleUploadedFile('page.png',buf.getvalue())},HTTP_X_CSRFTOKEN=self.csrf(client))
            self.assertEqual(response.status_code,200,response.content)
            file_id=response.json()['files'][-1]['id'];originals[file_id]=buf.getvalue()
        order=list(reversed(list(originals)))
        response=post(entry+'/',{'action':'reorder','order':order})
        self.assertEqual([f['id'] for f in response.json()['files']],order)
        for file_id in order:
            original=client.get(base+entry+'/files/'+file_id+'/'+qs+'&original=1')
            self.assertEqual(b''.join(original.streaming_content),originals[file_id])
            self.assertIn('attachment',original['Content-Disposition'])
            partial=client.get(base+entry+'/files/'+file_id+'/'+qs+'&original=1',HTTP_RANGE='bytes=1-5')
            self.assertEqual(partial.status_code,206)
            self.assertEqual(b''.join(partial.streaming_content),originals[file_id][1:6])
            self.assertEqual(partial['Content-Range'],f'bytes 1-5/{len(originals[file_id])}')
        self.config.deadline=timezone.now()-timedelta(seconds=1);self.config.save()
        self.assertEqual(post(entry+'/',{'action':'submit'}).status_code,400)
