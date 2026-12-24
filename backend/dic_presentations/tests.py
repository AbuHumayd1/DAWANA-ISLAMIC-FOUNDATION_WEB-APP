from datetime import date
import io
import tempfile
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient
from reportlab.pdfgen.canvas import Canvas
from .models import Category,Presentation
from .storage import checked,storage
from dic.models import CampEdition

def pdf():
    stream=io.BytesIO()
    canvas=Canvas(stream)
    canvas.drawString(50,50,'Synthetic presentation')
    canvas.showPage();canvas.save()
    return SimpleUploadedFile('synthetic.pdf',stream.getvalue(),content_type='application/pdf')

class PresentationTests(TestCase):
    def setUp(self):
        self.client=APIClient()
        self.owner=get_user_model().objects.create_user(username='slides-publisher',password='test',is_staff=True)
        self.viewer=get_user_model().objects.create_user(username='slides-viewer',password='test',is_staff=True)
        self.other=get_user_model().objects.create_user(username='other-staff',password='test',is_staff=True)
        self.edition=CampEdition.objects.create(name='Synthetic edition',year=2030,camp_start_date=date(2030,1,1),camp_end_date=date(2030,1,10))
        self.category=Category.objects.create(name='Synthetic category')
        self.owner.user_permissions.add(*Permission.objects.filter(content_type__app_label='dic_presentations',codename__in=['view_presentation','manage_presentation_drafts','publish_presentations','archive_presentations']))
        self.viewer.user_permissions.add(Permission.objects.get(content_type__app_label='dic_presentations',codename='view_presentation'))
        self.prefix='/api/v1/dic/presentations/'
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.override=override_settings(DEBUG=True,DIC_MEMORY_STORAGE='local',DIC_MEMORY_LOCAL_ROOT=self.temp.name,DIC_PRODUCTION_STORAGE=False)
        self.override.enable();self.addCleanup(self.override.disable)
    def test_workflow(self):
        self.client.force_authenticate(self.owner)
        r=self.client.post(self.prefix+'manage/',{'edition':self.edition.pk,'category':self.category.pk,'title':'Test slides','speaker':'Test speaker','date':'2030-01-01','visibility':'public','distribution_authorised':True,'original':pdf()},format='multipart')
        self.assertEqual(r.status_code,201,r.data)
        pk=r.data['id'];self.client.force_authenticate(None)
        self.assertEqual(self.client.get(self.prefix+'public/').data['results'],[])
        self.assertEqual(self.client.get(self.prefix+f'public/{pk}/files/original/').status_code,404)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(self.prefix+'manage/').status_code,403)
        self.client.force_authenticate(self.viewer)
        self.assertEqual(self.client.post(self.prefix+f'manage/{pk}/',{'action':'publish'},format='json').status_code,403)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(self.prefix+f'manage/{pk}/',{'action':'publish'},format='json').status_code,200)
        self.client.force_authenticate(None)
        self.assertEqual(len(self.client.get(self.prefix+'public/').data['results']),1)
        result=self.client.get(self.prefix+f'public/{pk}/files/original/')
        self.assertEqual(result.status_code,200);self.assertIn('no-store',result['Cache-Control'])
        self.assertTrue(b''.join(result.streaming_content).startswith(b'%PDF-'))
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(self.prefix+f'manage/{pk}/',{'action':'unpublish'},format='json').status_code,200)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(self.prefix+f'public/{pk}/files/original/').status_code,404)

    def test_restricted(self):
        p=Presentation.objects.create(edition=self.edition,category=self.category,title='Private',speaker='Synthetic',date=date(2030,1,1),visibility='campers',status='published',distribution_authorised=True,created_by=self.owner,original='camp-presentations/fake.pdf',original_size=10)
        self.assertEqual(self.client.get(self.prefix+f'public/{p.pk}/').status_code,404)
        self.assertIn(self.client.get('/api/v1/dic/participant/presentations/').status_code,(401,403))

    def test_office_file_validation_and_permissions(self):
        import zipfile
        from django.core.exceptions import ValidationError
        def pptx(active=False):
            stream=io.BytesIO()
            with zipfile.ZipFile(stream,'w') as archive:
                archive.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
                archive.writestr('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>')
                archive.writestr('ppt/presentation.xml','<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>')
                if active: archive.writestr('ppt/vbaProject.bin',b'macro')
            return SimpleUploadedFile('synthetic.pptx',stream.getvalue())
        self.assertEqual(checked(pptx(),'original')[0],'.pptx')
        with self.assertRaises(ValidationError): checked(pptx(True),'original')
        editor=get_user_model().objects.create_user(username='slides-editor',is_staff=True)
        editor.user_permissions.add(*Permission.objects.filter(content_type__app_label='dic_presentations',codename__in=['view_presentation','manage_presentation_drafts']))
        self.client.force_authenticate(editor)
        r=self.client.post(self.prefix+'manage/',{'edition':self.edition.pk,'category':self.category.pk,'title':'Synthetic slides','speaker':'Test','date':'2030-01-01','visibility':'public','distribution_authorised':True,'original':pptx(),'pdf':pdf()},format='multipart')
        self.assertEqual(r.status_code,201,r.data)
        pk=r.data['id'];self.assertTrue(r.data['has_pdf'])
        self.assertEqual(self.client.post(self.prefix+f'manage/{pk}/',{'action':'publish'},format='json').status_code,403)
        replacement=self.client.patch(self.prefix+f'manage/{pk}/',{'original':pdf()},format='multipart')
        self.assertEqual(replacement.status_code,200,replacement.data)
        self.assertEqual(replacement.data['format'],'PDF')
        self.assertEqual(self.client.post(self.prefix+f'manage/{pk}/',{'action':'archive'},format='json').status_code,403)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(self.prefix+f'manage/{pk}/',{'action':'archive'},format='json').status_code,200)

    def test_signature_required(self):
        from django.core.exceptions import ValidationError
        for filename in ('payload.pdf','payload.ppt','payload.pptx'):
            with self.assertRaises(ValidationError):
                checked(SimpleUploadedFile(filename,b'<html>bad</html>'),'original')
        self.assertEqual(checked(pdf(),'original')[0],'.pdf')

    @override_settings(DIC_PRESENTATIONS_EDGE_SECRET='test-only')
    def test_public_edge_requires_secret_and_published_public(self):
        p=Presentation.objects.create(edition=self.edition,category=self.category,title='Private',speaker='Synthetic',date=date(2030,1,1),visibility='campers',status='published',distribution_authorised=True,created_by=self.owner,original='camp-presentations/fake.pdf',original_size=10)
        endpoint=self.prefix+f'public/{p.pk}/edge/original/'
        self.assertEqual(self.client.get(endpoint).status_code,403)
        self.assertEqual(self.client.get(endpoint,HTTP_X_PRESENTATION_EDGE='test-only').status_code,404)
        p.visibility='public';p.status='draft';p.save()
        self.assertEqual(self.client.get(endpoint,HTTP_X_PRESENTATION_EDGE='test-only').status_code,404)

from dic.test_participant_portal import PortalFixtures, TEST_DELIVERY

@override_settings(**TEST_DELIVERY)
class PresentationCamperTests(PortalFixtures, TestCase):
    def test_verified_booking_only_own_edition_restricted_presentations(self):
        category=Category.objects.create(name='Synthetic presentation category')
        owner=get_user_model().objects.create_user(username='slides-author',is_staff=True)
        other=CampEdition.objects.create(name='Other edition',year=2031,camp_start_date=date(2031,1,1),camp_end_date=date(2031,1,10))
        def make(edition,visibility):
            return Presentation.objects.create(edition=edition,category=category,title='Synthetic slides',speaker='Synthetic speaker',date=date(2026,12,24),created_by=owner,visibility=visibility,status='published',distribution_authorised=True,original='camp-presentations/fake.pdf',original_size=10)
        own=make(self.edition,'campers')
        foreign=make(other,'campers')
        public=make(other,'public')
        client,response=self.login()
        endpoint='/api/v1/dic/participant/presentations/'
        result=client.get(endpoint)
        self.assertEqual(result.status_code,200,result.content)
        self.assertEqual({row['id'] for row in result.json()['results']},{str(own.pk),str(public.pk)})
        self.assertEqual(client.get(endpoint+str(foreign.pk)+'/').status_code,404)
        own.status='draft';own.save()
        self.assertEqual(client.get(endpoint+str(own.pk)+'/').status_code,404)
