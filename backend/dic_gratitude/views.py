import csv, uuid, math
from django.db import transaction
from django.db.models import Q, Sum
from django.http import StreamingHttpResponse,HttpResponse
from django.utils import timezone
from django.utils.http import content_disposition_header
from dic.promo_views import parse_range, media_chunks
from django.core.exceptions import ImproperlyConfigured, ValidationError as DjangoValidation
from django.shortcuts import get_object_or_404
from rest_framework.response import Response
from rest_framework.exceptions import PermissionDenied, ValidationError, APIException
from rest_framework.parsers import JSONParser, MultiPartParser, FormParser
from dic.models import CampEnrollment, HouseAllocation, CampEdition, RegistrationOrderItem
from dic.launch_models import AcademicAssignment
from dic.participant_api import PortalView, authorized_grant
from dic.participant_services import ensure_enrollment
from dic.registration_scope import operational_eligibility
from dic.operations_api import OperationsBaseView
from dic.operations_exports import spreadsheet_safe
from .access import require_owner,require_configured
from .models import Competition,Entry,Asset,Audit
from .files import storage,validate

STATUSES=['new','under_review','reviewed','shortlisted','finalist','winner']
FIELDS=['opened','deadline','instructions','formats','max_mb','max_entry_mb','max_edition_mb','max_pages','max_audio_seconds','max_entries','replace','criteria','rankings_by_class','retention_days']

def config_data(config): return {k:getattr(config or Competition(),k) for k in FIELDS}
def active(config): return config and config.opened and config.deadline and timezone.now()<config.deadline

def require_open(config):
    if not active(config):raise ValidationError('Submissions are closed.')
    try:storage._backend()
    except ImproperlyConfigured:raise ValidationError('Private story storage is unavailable.') from None
def id_value(value):
    try:return uuid.UUID(str(value))
    except (ValueError,TypeError):raise ValidationError('Invalid request reference.')
def text(value,maxlen):
    if not isinstance(value,str) or not value.strip() or len(value)>maxlen:raise ValidationError('Enter valid text.')
    return value.strip()

def serialize(entry,admin=False):
    result={'id':entry.pk,'title':entry.title,'format':entry.format,'status':entry.status,'submitted_at':entry.submitted_at,
        'files':[{'id':a.pk,'name':a.filename,'mime':a.mime,'position':a.position,'size':a.size,'has_original':bool(a.original_key)} for a in entry.assets.all()]}
    if admin: result.update(name=entry.participant_name,number=entry.number,house=entry.house,academic_class=entry.academic_class,
        review_status=entry.review_status,review_notes=entry.review_notes,scores=entry.scores)
    return result

def get_enrollment(request, item):
    grant=authorized_grant(request)
    if not isinstance(item,(str,int)) or not str(item).isdigit():raise ValidationError('Choose a camper.')
    source=RegistrationOrderItem.objects.filter(pk=item,order_id__in=[o.pk for o in grant.authorized_orders]).exclude(order__registration_basis='tutor').select_related('participant','order__edition').first()
    if not source:raise PermissionDenied('Eligible camper registration required.')
    enrollment=CampEnrollment.objects.filter(participant=source.participant,edition=source.order.edition).select_related('participant','edition').first()
    if enrollment and enrollment.source_item_id!=source.pk:raise PermissionDenied('Enrollment source requires review.')
    if not enrollment:enrollment=CampEnrollment(participant=source.participant,edition=source.order.edition,source_item=source)
    if not operational_eligibility(enrollment)['eligible']:raise PermissionDenied('Eligible camper registration required.')
    return enrollment

def download(request,asset,original=False):
    use_original=original and bool(asset.original_key)
    key=asset.original_key if use_original else asset.key
    size=asset.original_size if use_original else asset.size
    name=asset.original_name if use_original else asset.filename
    mime='application/octet-stream' if use_original else asset.mime
    inline=not original and mime.startswith(('audio/','image/'))
    try:
        start,end,partial=parse_range(request.headers.get('Range'),size)
    except ValueError:
        response=HttpResponse(status=416)
        response['Content-Range']=f'bytes */{size}'
    else:
        try:
            storage.assert_key(key)
            backend=storage._backend()
            if backend is not None:
                body=backend.open(key,'rb');body.seek(start)
            else:
                body=storage._client().get_object(Bucket=storage._bucket(),Key=key,Range=f'bytes={start}-{end}')['Body']
        except Exception:
            raise APIException('The original file is unavailable.') from None
        length=end-start+1
        response=StreamingHttpResponse(media_chunks(body,length),content_type=mime,status=206 if partial else 200)
        response._resource_closers.append(body.close)
        response['Content-Length']=str(length)
        response['Accept-Ranges']='bytes'
        response['Content-Disposition']=content_disposition_header(not inline,name)
        if partial:response['Content-Range']=f'bytes {start}-{end}/{size}'
    response['Cache-Control']='private, no-store'
    response['X-Content-Type-Options']='nosniff'
    response['Content-Security-Policy']="default-src 'none'; sandbox"
    response['Referrer-Policy']='no-referrer'
    return response

class CamperBase(PortalView):
    parser_classes=(JSONParser,MultiPartParser,FormParser)
    def initial(self,request,*args,**kwargs):
        super().initial(request,*args,**kwargs);require_configured()
    def context(self,request):
        item=request.query_params.get('item') or request.data.get('item')
        enrollment=get_enrollment(request,item)
        config=Competition.objects.filter(edition=enrollment.edition).first()
        return enrollment,config

class CamperEntries(CamperBase):
    def get(self,request):
        enrollment,config=self.context(request)
        return Response({'settings':config_data(config),'open':bool(active(config)),
            'results':[serialize(e) for e in Entry.objects.filter(enrollment=enrollment).exclude(status='withdrawn').prefetch_related('assets')]})
    @transaction.atomic
    def post(self,request):
        en,cfg=self.context(request)
        require_open(cfg)
        en=ensure_enrollment(en.source_item_id) if en._state.adding else en
        en=CampEnrollment.objects.select_for_update().get(pk=en.pk)
        cfg=Competition.objects.select_for_update().get(pk=cfg.pk);require_open(cfg)
        reference=id_value(request.data.get('request_id'))
        rows=Entry.objects.filter(enrollment=en)
        existing=rows.filter(request_id=reference).first()
        if existing:return Response(serialize(existing))
        if rows.exclude(status='withdrawn').count()>=cfg.max_entries:raise ValidationError('Entry limit reached. Continue your existing entry.')
        kind=request.data.get('format')
        if kind not in cfg.formats:raise ValidationError('Choose an accepted submission format.')
        house=HouseAllocation.objects.filter(edition=en.edition,participant=en.participant,status='allocated').values_list('house__name',flat=True).first() or ''
        cls=AcademicAssignment.objects.filter(edition=en.edition,participant=en.participant).values_list('academic_class__name',flat=True).first() or ''
        entry=Entry.objects.create(competition=cfg,enrollment=en,request_id=reference,title=text(request.data.get('title'),160),
            format=kind,participant_name=en.participant.full_name,number=en.participant_number,house=house,academic_class=cls)
        return Response(serialize(entry),status=201)

class CamperEntry(CamperBase):
    def entry(self,request,entry_id,lock=False):
        en,cfg=self.context(request)
        query=Entry.objects.select_for_update() if lock else Entry.objects
        entry=get_object_or_404(query,pk=entry_id,enrollment=en,competition=cfg)
        return entry,cfg
    @transaction.atomic
    def post(self,request,entry_id):
        entry,cfg=self.entry(request,entry_id,True)
        action=request.data.get('action')
        if action=='withdraw':
            if entry.status!='withdrawn':
                entry.status='withdrawn';entry.withdrawn_at=timezone.now();entry.save(update_fields=['status','withdrawn_at']);Audit.objects.create(entry=entry,action='withdraw')
            return Response({'status':'withdrawn'})
        if action=='submit' and entry.status=='submitted':return Response(serialize(entry))
        require_open(cfg)
        if action=='replace' and cfg.replace and entry.status=='submitted':
            entry.status='draft';entry.review_status='new';entry.review_notes='';entry.scores={};entry.submitted_at=None
            entry.save();Audit.objects.create(entry=entry,action='replace')
        elif entry.status!='draft':raise ValidationError('This entry is not editable.')
        if action=='upload':
            cfg=Competition.objects.select_for_update().get(pk=cfg.pk);require_open(cfg)
            if entry.format not in cfg.formats:raise ValidationError('Submission format is no longer accepted.')
            rid=id_value(request.data.get('request_id'))
            prior=entry.assets.filter(request_id=rid).first()
            if prior:return Response(serialize(entry))
            if entry.assets.count() >= (cfg.max_pages if entry.format=='handwritten' else 1):raise ValidationError('Remove an existing file or page first.')
            upload=request.FILES.get('file')
            if not upload or upload.size>cfg.max_mb*1024*1024:raise ValidationError('File exceeds maximum size.')
            from pathlib import Path
            original_data=upload.read() if entry.format=='handwritten' else b''
            upload.seek(0)
            data,mime,filename,digest=validate(upload,entry.format,cfg)
            original_key='gratitude/'+uuid.uuid4().hex if original_data else ''
            original_name='original'+Path(upload.name).suffix.lower() if original_data else ''
            requested=len(data)+len(original_data)
            def total(query):
                return (query.aggregate(n=Sum('size'))['n'] or 0)+(query.aggregate(n=Sum('original_size'))['n'] or 0)
            if total(entry.assets.all())+requested>cfg.max_entry_mb*1024*1024:raise ValidationError('Entry storage limit reached; remove a file first.')
            if total(Asset.objects.filter(entry__competition=cfg))+requested>cfg.max_edition_mb*1024*1024:raise ValidationError('Competition storage limit reached; contact the administrator.')
            if entry.assets.filter(digest=digest).exists():raise ValidationError('This file has already been added.')
            key='gratitude/'+uuid.uuid4().hex
            written=[]
            try:
                storage.put(key,data,mime);written.append(key)
                if original_key:
                    storage.put(original_key,original_data,'application/octet-stream');written.append(original_key)
                Asset.objects.create(entry=entry,request_id=rid,key=key,filename=filename,mime=mime,size=len(data),position=entry.assets.count(),digest=digest,original_key=original_key,original_name=original_name,original_size=len(original_data))
            except Exception:
                for attempted_key in written:
                    if attempted_key:delete_best_effort(attempted_key)
                raise APIException('Private upload failed. Retry this file.') from None
        elif action=='remove':
            asset=get_object_or_404(entry.assets,pk=id_value(request.data.get('file_id')))
            keys=[asset.key,asset.original_key];asset.delete()
            transaction.on_commit(lambda: [delete_best_effort(k) for k in keys if k])
        elif action=='reorder':
            order=request.data.get('order')
            if not isinstance(order,list):raise ValidationError('Invalid page order.')
            ids=[id_value(x) for x in order]
            assets={a.pk:a for a in entry.assets.all()}
            if len(ids)!=len(assets) or set(ids)!=set(assets):raise ValidationError('Choose every page exactly once.')
            for position,pk in enumerate(ids):assets[pk].position=position
            Asset.objects.bulk_update(assets.values(),['position'])
        elif action=='submit':
            if not entry.assets.exists():raise ValidationError('Add your story file first.')
            if entry.format not in cfg.formats or entry.assets.count()>(cfg.max_pages if entry.format=='handwritten' else 1):raise ValidationError('Check current submission limits.')
            entry.status='submitted';entry.submitted_at=timezone.now();entry.save(update_fields=['status','submitted_at']);Audit.objects.create(entry=entry,action='submit')
        elif action!='replace':raise ValidationError('Unknown action.')
        return Response(serialize(entry))

def delete_best_effort(key):
    try:storage.remove(key)
    except Exception:pass

class CamperAsset(CamperEntry):
    def get(self,request,entry_id,asset_id):
        entry,_=self.entry(request,entry_id)
        if entry.status=='withdrawn':raise PermissionDenied('Entry withdrawn.')
        return download(request,get_object_or_404(entry.assets,pk=asset_id),request.query_params.get('original')=='1')

class OwnerBase(OperationsBaseView):
    def initial(self,request,*args,**kwargs):
        super().initial(request,*args,**kwargs);require_owner(request.user)

class OwnerEntries(OwnerBase):
    def get(self,request):
        cfg=Competition.objects.filter(edition__year=2026).first()
        query=Entry.objects.filter(competition=cfg,status='submitted')
        counts={'total':query.count()}
        counts.update({k:query.filter(format=k).count() for k in ['document','handwritten','audio']})
        counts.update({k:query.filter(review_status=k).count() for k in STATUSES})
        counts['unreviewed']=counts['new']+counts['under_review']
        counts['reviewed']=sum(counts[k] for k in ['reviewed','shortlisted','finalist','winner'])
        from datetime import date
        if request.query_params.get('date'):
            try: date.fromisoformat(request.query_params['date'])
            except ValueError: raise ValidationError('Choose a valid date.')
        for param,field in [('house','house'),('class','academic_class'),('format','format'),('status','review_status'),('date','submitted_at__date')]:
            if request.query_params.get(param):query=query.filter(**{field:request.query_params[param]})
        search=request.query_params.get('search','')[:100]
        if search:query=query.filter(Q(participant_name__icontains=search)|Q(number__icontains=search)|Q(title__icontains=search))
        if request.query_params.get('export')=='csv':
            response=HttpResponse(content_type='text/csv');response['Content-Disposition']='attachment; filename="gratitude-results.csv"'
            writer=csv.writer(response);writer.writerow(['Rank','Name','Number','House','Class','Title','Status','Total'])
            rank={}
            for entry in sorted(query,key=lambda e:((e.academic_class if cfg and cfg.rankings_by_class else ''),-sum(e.scores.values()),e.submitted_at)):
                group=entry.academic_class if cfg and cfg.rankings_by_class else ''
                rank[group]=rank.get(group,0)+1
                writer.writerow([spreadsheet_safe(str(v)) for v in [rank[group],entry.participant_name,entry.number,entry.house,entry.academic_class,entry.title,entry.review_status,sum(entry.scores.values())]])
            Audit.objects.create(action='export');return response
        try: page=max(1,min(10000,int(request.query_params.get('page',1))))
        except ValueError:raise ValidationError('Invalid page.')
        return Response({'settings':config_data(cfg),'counts':counts,'page':page,'count':query.count(),
          'results':[serialize(e,True) for e in query.prefetch_related('assets').order_by('-submitted_at')[(page-1)*25:page*25]]})
    @transaction.atomic
    def post(self,request):
        edition=get_object_or_404(CampEdition,year=2026)
        cfg,_=Competition.objects.select_for_update().get_or_create(edition=edition)
        from rest_framework import serializers
        class ConfigSerializer(serializers.ModelSerializer):
            class Meta:model=Competition;fields=FIELDS
        serializer=ConfigSerializer(cfg,data=request.data,partial=True);serializer.is_valid(raise_exception=True)
        data=serializer.validated_data
        if 'formats' in data and (not isinstance(data['formats'],list) or not data['formats'] or any(f not in ['document','handwritten','audio'] for f in data['formats'])):raise ValidationError('Choose accepted formats.')
        if 'criteria' in data and (not isinstance(data['criteria'],list) or not 1<=len(data['criteria'])<=10 or any(not isinstance(x,str) or not 0<len(x)<=100 for x in data['criteria']) or len(set(data['criteria']))!=len(data['criteria'])):raise ValidationError('Choose distinct scoring criteria.')
        updated=serializer.save()
        if updated.opened:require_open(updated)
        Audit.objects.create(action='settings')
        return Response(config_data(cfg))

class OwnerEntry(OwnerBase):
    @transaction.atomic
    def post(self,request,entry_id):
        entry=get_object_or_404(Entry.objects.select_for_update().select_related('competition'),pk=entry_id,status='submitted')
        status=request.data.get('review_status')
        notes=request.data.get('review_notes','')
        scores=request.data.get('scores',{})
        if status not in STATUSES or not isinstance(notes,str) or len(notes)>5000 or not isinstance(scores,dict) or any(k not in entry.competition.criteria or isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v) or not 0<=v<=20 for k,v in scores.items()):raise ValidationError('Invalid review.')
        entry.review_status=status;entry.review_notes=notes;entry.scores=scores;entry.save(update_fields=['review_status','review_notes','scores'])
        Audit.objects.create(entry=entry,action='review')
        return Response(serialize(entry,True))

class OwnerAsset(OwnerBase):
    def get(self,request,entry_id,asset_id):
        return download(request,get_object_or_404(Asset,pk=asset_id,entry_id=entry_id,entry__status='submitted'),request.query_params.get('original')=='1')
