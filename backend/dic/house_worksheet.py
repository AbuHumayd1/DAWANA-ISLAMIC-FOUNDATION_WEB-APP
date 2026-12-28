"""Compact, name-only printable daily checklists; scoring authority stays server-side."""
import io
import unicodedata
from .scoring_catalogue import INDIVIDUAL_ACTIVITIES, COLLECTIVE_ACTIVITIES, PRAYERS, RAWATIB, DAILY_INDIVIDUAL, DAILY_COLLECTIVE


def printable(value):
    return ''.join(c for c in unicodedata.normalize('NFKD',str(value)) if not unicodedata.combining(c)).replace('ʿ', "'").replace('ʾ', "'")


def worksheet_groups(year=2026):
    if year == 2026:
        return [('Individual activities', [(printable(a.name), a.points) for a in DAILY_INDIVIDUAL])]
    prayers = [(f'{prayer.title()} {label}', points) for prayer in PRAYERS
        for label, points in [('before Adhan',3),('before Iqamah',2),('congregation',2),('Adhkar',2)]]
    rawatib = [(f'Rawatib {period.replace("_"," ")}',2) for period in RAWATIB]
    activities = [(printable(a.name),a.points) for a in INDIVIDUAL_ACTIVITIES if a.frequency not in ('prayer','rawatib')]
    return [('Prayer punctuality & worship', prayers[:12]), ('Prayer & Sunnah Rawatib', prayers[12:]+rawatib),
        *[('Individual activities',activities[i:i+16]) for i in range(0,len(activities),16)],
        ('Collective participation',[(printable(a.name),a.points) for a in COLLECTIVE_ACTIVITIES if a.threshold])]


def render_daily_worksheet(edition, house, rows, day):
    from reportlab.pdfgen import canvas
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.colors import HexColor
    from reportlab.lib.utils import simpleSplit
    from .premium_badge_concepts import register_fonts
    register_fonts()
    output = io.BytesIO()
    width,height = landscape(A4)
    pdf = canvas.Canvas(output,pagesize=(width,height))
    pdf.setTitle('Daily house worksheet')
    margin=24
    usable=width-2*margin
    name_width=175
    header_height=70
    row_height=12
    page=0
    simplified = getattr(edition, 'year', day.year) == 2026
    ink=HexColor('#172420')
    green=HexColor('#103E30')
    line=HexColor('#a6b6ab')
    def heading(title):
        nonlocal page
        page+=1
        pdf.setFillColor(green)
        pdf.setFont('PremiumBold',11)
        pdf.drawString(margin,height-24,'DAWANA ISLAMIC FOUNDATION')
        pdf.setFont('PremiumBold',15)
        pdf.drawString(margin,height-43,title)
        pdf.setFont('PremiumSans',10)
        pdf.drawString(margin,height-59,f'{edition.name} | {house.name} | {day}')
        pdf.setFont('PremiumSans',8)
        pdf.drawRightString(width-margin,height-24,f'{len(rows)} assigned members')
        pdf.drawString(margin,height-72, 'Tick observed achievements only. One award per camper/activity/day; no extra monitoring is required.' if simplified else 'Tick verified activities only. One punctuality box per prayer. Blank = not verified. Secretariat applies scoring rules.')
    def footer():
        pdf.setFillColor(ink)
        pdf.setFont('PremiumSans',8)
        pdf.drawString(margin,21,'House leader: ____________________   Signature: ______________')
        pdf.drawRightString(width-margin,21,f'Confidential | {page}')
        pdf.showPage()
    for title,columns in worksheet_groups(getattr(edition, 'year', day.year)):
        for start in range(0,max(1,len(rows)),30):
            heading(title)
            top=height-82
            cell=(usable-name_width)/len(columns)
            pdf.setFillColor(HexColor('#e2ece5'))
            pdf.rect(margin,top-header_height,usable,header_height,stroke=0,fill=1)
            pdf.setFillColor(ink)
            pdf.setFont('PremiumBold',9)
            pdf.drawString(margin+5,top-16,'Camper name')
            for i,(label,points) in enumerate(columns):
                x=margin+name_width+i*cell
                pdf.setFont('PremiumSans',7)
                wrapped=simpleSplit(label,'PremiumSans',7,cell-4)
                for j,word in enumerate(wrapped):
                    pdf.drawCentredString(x+cell/2,top-10-j*8,word)
                pdf.setFont('PremiumBold',8)
                pdf.drawCentredString(x+cell/2,top-header_height+7,f'+{points}')
            y=top-header_height
            for row in rows[start:start+30]:
                pdf.setStrokeColor(line)
                pdf.setLineWidth(.35)
                pdf.line(margin,y,margin+usable,y)
                name=str(row['name'])
                size=9
                while size>5 and pdf.stringWidth(name,'PremiumSans',size)>name_width-10:
                    size-=.25
                pdf.setFillColor(ink)
                pdf.setFont('PremiumSans',size)
                pdf.drawString(margin+5,y-9.5,name)
                for i in range(len(columns)):
                    x=margin+name_width+(i+.5)*cell
                    pdf.setStrokeColor(ink)
                    pdf.setLineWidth(.65)
                    pdf.rect(x-4.5,y-11,9,9,stroke=1,fill=0)
                y-=row_height
            pdf.setStrokeColor(line)
            pdf.line(margin,y,margin+usable,y)
            pdf.rect(margin,y,usable,top-y,stroke=1,fill=0)
            footer()
    # Attendance-based collective activities retain per-person ticks rather than
    # treating a house leader's check as proof of the threshold.
    # Render these with the same roster grid through worksheet_groups below.
    heading('Collective house activities')
    pdf.setFont('PremiumSans',9)
    pdf.drawString(margin,height-88,'One winning house per activity per day across camp. Officials may leave awards unassigned.' if simplified else 'Tick completed activities; official points, thresholds and exemptions are verified by the secretariat.')
    collective = DAILY_COLLECTIVE if simplified else COLLECTIVE_ACTIVITIES
    for i,a in enumerate(a for a in collective if not a.threshold):
        y=height-110-i*24
        pdf.setStrokeColor(ink)
        pdf.rect(margin,y-2,11,11,stroke=1,fill=0)
        pdf.setFillColor(ink)
        pdf.setFont('PremiumSans',10)
        label=f'{printable(a.name)} (+{a.points})'
        if a.threshold: label+=f' | {a.threshold}% participation'
        pdf.drawString(margin+20,y,label)
    footer()
    pdf.save()
    return output.getvalue()
