from pathlib import Path
import hmac
from django.conf import settings
from django.core.exceptions import ValidationError, ImproperlyConfigured
from django.db import transaction
from django.db.models import Q, Sum
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.authentication import SessionAuthentication
from rest_framework.exceptions import PermissionDenied, ValidationError as Invalid
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView
from dic.models import CampEdition
from dic.participant_api import authorized_grant
from dic.portal_accounts import booking_eligible
from dic.timetable_models import TimetableEntry
from .models import Presentation, Category, PresentationAudit
from .storage import storage, MIMES, MAX_SIZE

VIEW = 'dic_presentations.view_presentation'
EDIT = 'dic_presentations.manage_presentation_drafts'
PUBLISH = 'dic_presentations.publish_presentations'
ARCHIVE = 'dic_presentations.archive_presentations'

def allowed(user, permission):
    return bool(user.is_authenticated and user.is_active and user.is_staff and user.has_perm(VIEW) and user.has_perm(permission))

def require(request, permission):
    if not allowed(request.user, permission):
        raise PermissionDenied('Presentation management permission required.')

class NoStore(APIView):
    authentication_classes = (SessionAuthentication,)
    permission_classes = (AllowAny,)
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = 'dic_participant_session'
    def finalize_response(self, request, response, *args, **kwargs):
        result = super().finalize_response(request,response,*args,**kwargs)
        result['Cache-Control'] = 'private, no-store, max-age=0'
        result['X-Content-Type-Options'] = 'nosniff'
        return result

class Metadata(serializers.ModelSerializer):
    class Meta:
        model = Presentation
        fields = ['edition','programme','category','title','speaker','session','date','description','visibility','distribution_authorised']
    def validate(self,data):
        edition=data.get('edition',getattr(self.instance,'edition',None))
        programme=data.get('programme',getattr(self.instance,'programme',None))
        if programme and programme.edition_id!=edition.pk:
            raise serializers.ValidationError('Select a programme from the same camp edition.')
        category=data.get('category',getattr(self.instance,'category',None))
        if not category.active:
            raise serializers.ValidationError('Choose an active category.')
        if programme:
            if not data.get('session') and not getattr(self.instance,'session',''):
                data['session'] = str(programme.title or programme.description)[:150]
            if not data.get('speaker') and not getattr(self.instance,'speaker',''):
                data['speaker'] = str(programme.lecturer)[:150]
        return data

def row(p, manage=False):
    data={'id':str(p.pk),'title':p.title,'speaker':p.speaker,'session':p.session,'date':p.date,'edition':p.edition_id,'edition_name':p.edition.name,'category':p.category.name,'category_id':p.category_id,'description':p.description,
          'format':Path(p.original).suffix[1:].upper(),'has_pdf':bool(p.pdf or p.original.endswith('.pdf')),'has_cover':bool(p.cover),'size':p.original_size,'public':p.visibility=='public'}
    if manage:
        data.update(status=p.status,visibility=p.visibility,distribution_authorised=p.distribution_authorised,programme=p.programme_id)
    return data

def eligible_editions(request):
    grant=authorized_grant(request)
    return {order.edition_id for order in grant.authorized_orders if booking_eligible(order)}

def accessible(request, scope):
    rows=Presentation.objects.select_related('edition','category')
    if scope=='manage':
        require(request,VIEW)
        return rows
    rows=rows.filter(status='published',distribution_authorised=True)
    query=Q(visibility='public')
    if scope=='camper':
        query |= Q(visibility='campers',edition_id__in=eligible_editions(request))
    return rows.filter(query)

def list_rows(request,scope):
    qs=accessible(request,scope)
    q=request.query_params.get('q','')[:150]
    if q: qs=qs.filter(Q(title__icontains=q)|Q(speaker__icontains=q))
    for field in ('category','edition'):
        value=request.query_params.get(field)
        if value and value.isdecimal(): qs=qs.filter(**{field+'_id':int(value)})
    d=request.query_params.get('date')
    if d:
        try: qs=qs.filter(date=serializers.DateField().to_internal_value(d))
        except serializers.ValidationError: raise Invalid('Invalid date.')
    qs=qs.order_by('date' if request.query_params.get('sort')=='oldest' else '-date','pk')
    try: page=max(1,min(1000,int(request.query_params.get('page',1))))
    except ValueError: raise Invalid('Invalid page.')
    results=list(qs[(page-1)*24:page*24+1])
    return {'results':[row(p,scope=='manage') for p in results[:24]],'next':len(results)>24,'page':page,
            'categories':list(Category.objects.filter(active=True).values('id','name')),
            'editions':list(CampEdition.objects.filter(pk__in=accessible(request,scope).values('edition_id')).values('id','name')) if scope!='manage' else list(CampEdition.objects.values('id','name'))}

class Library(NoStore):
    def get(self,request,scope):
        result=list_rows(request,scope)
        if scope=='manage':
            result['permissions']={name:allowed(request.user,perm) for name,perm in [('edit',EDIT),('publish',PUBLISH),('archive',ARCHIVE)]}
            result['programmes']=list(TimetableEntry.objects.filter(edition__is_active=True).values('id','edition_id','title','date','lecturer','description')[:500])
        return Response(result)

    @transaction.atomic
    def post(self, request, scope):
        if scope!='manage': raise PermissionDenied()
        require(request,EDIT)
        return self.save(request)

    def save(self,request,pk=None):
        instance=None
        if pk is not None:
            instance=get_object_or_404(Presentation.objects.select_for_update(),pk=pk)
            if instance.status!='draft':
                raise Invalid('Unpublish the presentation before editing or replacing files.')
        fields=request.data.copy()
        if fields.get('programme') == '': fields['programme']=None
        serializer=Metadata(instance,data=fields,partial=instance is not None)
        serializer.is_valid(raise_exception=True)
        if not instance and 'original' not in request.FILES: raise Invalid('Choose an original presentation file.')
        edition=serializer.validated_data.get('edition',getattr(instance,'edition',None))
        CampEdition.objects.select_for_update().get(pk=edition.pk)
        # Bound feature-specific active storage per edition; archived or superseded
        # objects are separately inventoried before owner-approved deletion.
        usage=Presentation.objects.filter(edition=edition).aggregate(a=Sum('original_size'),b=Sum('pdf_size'),c=Sum('cover_size'))
        if sum(v or 0 for v in usage.values())+sum(f.size for f in request.FILES.values())>512*1024*1024:
            raise Invalid('Presentation library storage limit reached; contact the administrator.')
        values={}
        try:
            for name in ('original','pdf','cover'):
                upload=request.FILES.get(name)
                if upload:
                    key,size=storage.put(upload,name)
                    values[name]=key
                    values[name+'_size']=size
            if instance:
                p=serializer.save(**values)
            else:
                p=serializer.save(created_by=request.user,**values)
            PresentationAudit.objects.create(presentation=p,actor=request.user,action='edited' if instance else 'uploaded')
        except Exception as exc:
            for name in ('original','pdf','cover'):
                if name in values:
                    try: storage.remove_uncommitted(values[name])
                    except Exception: pass  # Report orphan inventory through maintenance, never log credentials.
            if isinstance(exc,ValidationError): raise Invalid(exc.messages)
            if isinstance(exc,ImproperlyConfigured): raise Invalid('Private upload storage is not yet available.')
            raise
        return Response(row(p,True),status=200 if instance else 201)

class Detail(Library):
    def get(self,request,scope,pk):
        return Response(row(get_object_or_404(accessible(request,scope),pk=pk),scope=='manage'))

    @transaction.atomic
    def patch(self,request,scope,pk):
        if scope!='manage': raise PermissionDenied()
        require(request,EDIT)
        return self.save(request,pk)

    @transaction.atomic
    def post(self,request,scope,pk):
        if scope!='manage': raise PermissionDenied()
        action=request.data.get('action')
        require(request, ARCHIVE if action=='archive' else PUBLISH)
        p=get_object_or_404(Presentation.objects.select_for_update(),pk=pk)
        if action=='publish':
            if p.status!='draft' or p.visibility=='private' or not p.distribution_authorised:
                raise Invalid('Publish an authorised draft with Public or Campers only visibility.')
            p.status='published'
        elif action=='unpublish' and p.status=='published':
            p.status='draft'
        elif action=='archive' and p.status=='draft':
            p.status='archived'
        else: raise Invalid('Invalid publication transition.')
        p.save(update_fields=['status','updated_at'])
        PresentationAudit.objects.create(presentation=p,actor=request.user,action=action)
        return Response(row(p,True))

def file_key(p,kind):
    if kind=='pdf': return p.pdf or (p.original if p.original.endswith('.pdf') else '')
    if kind=='original': return p.original
    if kind=='cover': return p.cover
    raise Invalid('Invalid file format.')

class PublicEdge(NoStore):
    def get(self,request,pk,kind):
        secret=getattr(settings,'DIC_PRESENTATIONS_EDGE_SECRET','')
        supplied=request.headers.get('X-Presentation-Edge','')
        if not secret or not hmac.compare_digest(secret.encode(),supplied.encode()): raise PermissionDenied()
        p=get_object_or_404(accessible(request,'public'),pk=pk)
        key=file_key(p,kind)
        if not key: raise Invalid('File unavailable.')
        try: storage._backend()
        except ImproperlyConfigured: raise Invalid('Private file storage is not yet available.')
        if not getattr(settings,'DIC_PRODUCTION_STORAGE',False): raise PermissionDenied()
        url=storage._client().generate_presigned_url('get_object',Params={'Bucket':storage._bucket(),'Key':key},ExpiresIn=30)
        return Response({'url':url,'mime':MIMES[Path(key).suffix]})

class File(NoStore):
    def get(self,request,scope,pk,kind):
        p=get_object_or_404(accessible(request,scope),pk=pk)
        if scope in ('public','camper') and p.visibility=='public' and getattr(settings,'DIC_PRODUCTION_STORAGE',False):
            raise PermissionDenied('Use the published website to download this presentation.')
        key=file_key(p,kind)
        if not key: raise Invalid('File unavailable.')
        ext=Path(key).suffix
        # Office files always download; PDF preview is isolated in the browser's PDF viewer.
        try: body=storage.download(key)
        except ImproperlyConfigured: raise Invalid('Private file storage is not yet available.')
        response=FileResponse(body,as_attachment=(kind=='original'),filename='presentation'+ext,content_type=MIMES[ext])
        response['Content-Security-Policy']="sandbox; default-src 'none'; frame-ancestors 'self' https://dawanaislamicfoundation.org https://dawana-islamic-foundation-web-app.pages.dev"
        response['Referrer-Policy']='no-referrer'
        return response
