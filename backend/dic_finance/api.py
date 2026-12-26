import csv
import io
from datetime import date
from django.core.exceptions import ObjectDoesNotExist, ValidationError as ModelValidationError
from django.db import IntegrityError
from django.http import HttpResponse
from django.template.loader import render_to_string
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.response import Response
from dic.operations_api import OperationsBaseView, _edition_from_request
from dic.operations_exports import spreadsheet_safe
from .models import Entry
from .services import (require, snapshot, command, audit, finance_storage_ready,
                       finance_summary, finance_period_summary, action_permissions, EDITABLE_STATUSES, finalize_legacy_eligible)
from dic.models import CampEdition, RegistrationCategory


class FinanceView(OperationsBaseView):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        require(request.user)
        if request.method=='GET' and request.query_params.get('metadata')=='1': return
        if not finance_storage_ready():
            error = APIException('Finance setup is pending an approved migration. No financial totals are available.')
            error.status_code=503
            raise error

    def get(self, request):
        if request.query_params.get('metadata')=='1':
            return Response({'editions':list(CampEdition.objects.order_by('-year').values('id','name','is_active'))})
        bootstrap = request.query_params.get('bootstrap') == '1'
        edition = CampEdition.objects.filter(is_active=True).first() if bootstrap else _edition_from_request(request)
        if not edition and bootstrap:
            return Response({'edition': None})
        if not edition: raise ValidationError('Choose a camp edition.')
        if request.query_params.get('summary')=='1':
            return Response({'summary':finance_summary(edition)})
        if request.query_params.get('receipt'):
            require(request.user,'view_details')
            try: entry=Entry.objects.get(pk=request.query_params['receipt'],edition=edition)
            except (ObjectDoesNotExist,ValueError,ModelValidationError): raise ValidationError('Receipt not found in this edition.')
            if not entry.receipt: raise ValidationError('No receipt is attached.')
            audit(request.user,'receipt_download',entry,edition=edition.pk)
            response=HttpResponse(bytes(entry.receipt),content_type='application/octet-stream')
            extension={'application/pdf':'pdf','image/png':'png','image/jpeg':'jpg'}.get(entry.receipt_type,'bin')
            response['Content-Disposition']=f'attachment; filename="finance-receipt-{entry.pk}.{extension}"'
            response['X-Content-Type-Options']='nosniff'
            return response
        filters = {key:request.query_params.get(key,'').strip() for key in ['date_from','date_to','category','finance_category','status','payment_status','q','kind']}
        try:
            for key in ['date_from','date_to']:
                if filters[key]: filters[key]=date.fromisoformat(filters[key]).isoformat()
            for key in ['category','finance_category']:
                if filters[key] and int(filters[key])<=0: raise ValueError
            if filters['date_from'] and filters['date_to'] and filters['date_from']>filters['date_to']: raise ValueError
            if filters['kind'] not in ('','all','income','expense','registration') or len(filters['q'])>160: raise ValueError
        except (ValueError,TypeError): raise ValidationError('Use valid dates, category IDs and an ordered date range.')
        detailed = request.user.has_perm('dic_finance.can_view_details_finance')
        report = request.query_params.get('export','')
        if request.query_params.get('report_summary') == '1':
            require(request.user,'export'); require(request.user,'view_details')
            return Response({'summary':finance_period_summary(edition,filters)})
        if report:
            require(request.user,'export'); require(request.user,'view_details')
            # Comprehensive statements are complete, date-limited ledger
            # snapshots, independent of the current transaction search/list.
            if report=='summary':
                filters={key: value if key in ('date_from','date_to') else '' for key,value in filters.items()}
        output=request.query_params.get('output','csv')
        if output not in ('csv','print','pdf','xlsx'): raise ValidationError('Choose PDF, Excel, CSV or print output.')
        workspace = request.query_params.get('workspace') == '1'
        compact = request.query_params.get('compact') == '1'
        if workspace and any(filters.values()):
            raise ValidationError('Workspace bootstrap requires unfiltered transactions.')
        if not detailed and not report and (workspace or compact):
            summary = finance_period_summary(edition, filters)
            return Response({'edition':{'id':edition.pk,'name':edition.name},'summary':summary,
                             'permissions':action_permissions(request.user),'income_sources':[],
                             'transactions':[],'counts':{'transactions':0}})
        data = snapshot(edition,filters,for_report=bool(report))
        if not (workspace or compact):
            data['registration_categories']=list(RegistrationCategory.objects.filter(edition=edition).values('id','name'))
        if report:
            choices = {'registration':data['payments'],'reconciliation':data['payments'],
                'income':[r for r in data['entries'] if r['kind']=='income' and r['status']=='approved' and not r['is_deleted']],
                'expenses':[r for r in data['entries'] if r['kind']=='expense' and r['status']=='paid' and not r['is_deleted']],
                'budgets':data['budgets'],'summary':[data['summary']]}
            if report not in choices: raise ValidationError('Choose a supported Finance CSV report.')
            if output in ('pdf','xlsx'):
                # Reports use the reader-friendly renderer; no frontend state is trusted.
                from .reader_exports import TITLES, pdf, workbook
                if report not in TITLES: raise ValidationError('Choose a supported financial statement.')
                period = ('Reporting period: ' + (filters['date_from'] or 'Start of records') + ' to ' + (filters['date_to'] or 'Latest records'))
                other_filters = [key.replace('_',' ') + ': ' + value for key,value in filters.items() if value and key not in ('date_from','date_to')]
                if other_filters: period += ' | ' + '; '.join(other_filters)
                payload = pdf(data,report,edition,period) if output=='pdf' else workbook(data,report,edition,period)
                audit(request.user,'export',edition,report=report,filters=filters,output=output)
                response=HttpResponse(payload, content_type='application/pdf' if output=='pdf' else 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
                response['Content-Disposition']=f'attachment; filename="dic-finance-{edition.pk}-{report}.{output}"'
                response['Cache-Control']='private, no-store'
                return response
            rows = choices[report]
            if len(rows)>5000: raise ValidationError('Narrow your filters to 5,000 rows or fewer.')
            headers = list(rows[0]) if rows else ['No matching records']
            stream=io.StringIO(); writer=csv.writer(stream); writer.writerow(headers)
            for row in rows: writer.writerow([spreadsheet_safe(row.get(key,'')) for key in headers])
            audit(request.user,'export',edition,report=report,filters=filters,count=len(rows))
            if output=='print':
                return HttpResponse(render_to_string('dic/finance_report.html',dict(edition=edition,
                    title=report,headers=headers,rows=[[row.get(key,'') for key in headers] for row in rows],
                    filters=filters,semantics='NGN kobo. Budgets and approved commitments are not cash. Net position is recorded activity, not bank settlement or available operating balance.')),
                    content_type='text/html; charset=utf-8')
            response=HttpResponse('\ufeff'+stream.getvalue(),content_type='text/csv; charset=utf-8')
            response['Content-Disposition']=f'attachment; filename="dic-finance-{edition.pk}-{report}.csv"'
            return response
        permissions = action_permissions(request.user)
        data.update(edition={'id':edition.pk,'name':edition.name}, filters=filters,
            permissions=permissions,
            semantics='NGN kobo. Registration: verified charges less documented refunds/reversals on the original receipt date, not bank settlement. Available balance is the recorded position. Date ranges use Africa/Lagos and distinguish opening and closing balances; search, kind and status filter lists only. Budget totals are edition-wide.')
        if not detailed:
            for key in ['payments','entries','transactions','income_sources','budgets','budget_history']: data[key]=[]
        else:
            # Read and mutation capabilities are explicit; a client cannot
            # infer final-record authority from general finance access.
            for entry in data['entries']:
                capability = permissions['edit_manual_income' if entry['kind']=='income' else 'edit_manual_expenses']
                enabled = capability and entry['status'] in EDITABLE_STATUSES and not entry['is_deleted']
                entry.update(can_edit=enabled,can_delete=enabled,can_finalize_legacy=capability and finalize_legacy_eligible(entry))
            if workspace:
                # Precompute first pages for the four tabs in the same
                # consistent snapshot. Each record is encoded exactly once.
                indexed, pages = {}, {}
                for kind in ('all','income','expense','registration'):
                    candidates = data['transactions'] if kind=='all' else [row for row in data['transactions'] if row['kind']==kind]
                    keys=[]
                    for row in candidates[:50]:
                        key=f"{row['kind']}:{row['id']}"
                        indexed[key]=row
                        keys.append(key)
                    pages[kind]={'keys':keys,'count':len(candidates)}
                result={key:data[key] for key in ('edition','summary','permissions','income_sources','budgets','budget_history','categories')}
                result['budget_history']=data['budget_history'][:50]
                # Provider controls only use IDs and references, not a second
                # copy of the private transaction evidence.
                result['payments']=[{'id':row['id'],'reference':row['reference']} for row in data['payments'][:50]]
                result.update(workspace_pages=pages,transaction_index=indexed)
                return Response(result)
            # Entries and combined rows share the same record objects;
            # registration transaction permissions are always false.
            try: page=max(1,int(request.query_params.get('page','1')))
            except ValueError: raise ValidationError('Page must be an integer.')
            keys=['payments','entries','transactions','budget_history']
            data['counts']={key:len(data[key]) for key in keys}
            for key in keys: data[key]=data[key][(page-1)*50:page*50]
            data['page']=page
        if compact:
            data['payments']=[{'id':row['id'],'reference':row['reference']} for row in data['payments']]
            data={key:data[key] for key in ('edition','summary','permissions','income_sources','budgets','budget_history','categories','payments','transactions','counts','page') if key in data}
            return Response(data)
        # The overview needs five recent transactions and funding sources, not
        # three duplicated 50-row datasets or private reconciliation histories.
        if request.query_params.get('overview') == '1' or bootstrap:
            snapshot_rows = data['transactions']
            data = {key:data[key] for key in ('edition','summary','permissions','income_sources')}
            # Recent rows retain their original capabilities and audit version.
            data['transactions'] = snapshot_rows[:5] if detailed else []
        return Response(data)

    def post(self, request):
        edition = _edition_from_request(request)
        if not edition: raise ValidationError('Choose a camp edition.')
        try: result=command(edition,request.user,request.data)
        except ObjectDoesNotExist: raise ValidationError('Record/category not found in the selected edition.')
        except IntegrityError: raise ValidationError('This reference or category already exists. Refresh; do not submit a duplicate.')
        except (ValueError,TypeError,ModelValidationError): raise ValidationError('Check the submitted identifiers, dates and amounts.')
        if isinstance(result,list):
            return Response({'id':str(result[0].pk),'ids':[str(row.pk) for row in result],
                             'status':result[0].status,'summary':finance_summary(edition)},status=201)
        return Response({'id':str(result.pk),'status':getattr(result,'status','recorded')},status=201)
