"""Photo-free executive DIC badge. Existing callers establish all authority."""
import io
import re
from .portrait_pdf import geometry, mm, A4, require_pdf_dependencies, image_data
from .premium_badge_concepts import BadgePainter, register_fonts
from .identity_branding import official_logo_data

QR = (28.5, 79, 33)
GREEN, GOLD, IVORY = '#103e30', '#b79b58', '#fffdf6'


def render_executive_pdf(cards):
    require_pdf_dependencies()
    from reportlab.pdfgen import canvas
    from reportlab.lib.utils import ImageReader
    import qrcode
    register_fonts()
    logo = official_logo_data()
    if not logo:
        raise ValueError('The unchanged official logo asset is required.')
    width, height, gap = geometry()
    output = io.BytesIO()
    pdf = canvas.Canvas(output, pagesize=A4, pageCompression=1)
    pdf.setTitle('Darul Islam Camp - Participant ID')
    for index, card in enumerate(cards):
        if index and index % 4 == 0:
            pdf.showPage()
        pdf.saveState()
        pdf.translate((A4[0]-2*width-gap)/2+index%2*(width+gap),
            A4[1]-(A4[1]-2*height-gap)/2-height-(index%4//2)*(height+gap))
        p = BadgePainter(pdf)
        p.box(0,0,90,130,GREEN)
        p.box(1.2,1.2,87.6,127.6,IVORY,GOLD,radius=2.5)
        # Curved gold-edged header and footer, drawn as vector paths.
        def pt(x,t): return x*mm,(130-t)*mm
        top = pdf.beginPath()
        top.moveTo(*pt(2,2)); top.lineTo(*pt(88,2)); top.lineTo(*pt(88,30))
        top.curveTo(*pt(58,14),*pt(29,33),*pt(2,25)); top.close()
        pdf.setFillColor(p.colour(GREEN)); pdf.setStrokeColor(p.colour(GOLD)); pdf.setLineWidth(.6*mm)
        pdf.drawPath(top,stroke=1,fill=1)
        p.box(10,5,19,16,IVORY,radius=1.2)
        pdf.drawImage(image_data(logo),11*mm,(130-20)*mm,17*mm,14*mm,preserveAspectRatio=True,anchor='c',mask='auto')
        p.text('DAWANA ISLAMIC FOUNDATION',34,5,45,15,size=12,minimum=9,font='PremiumSerif',colour=IVORY,align=0)
        p.text(card['enrollment'].edition.name,5,33,80,8,size=16,minimum=10,font='PremiumSerif',colour=GREEN)
        p.box(25,42,40,5,'#f1e9d5',radius=2)
        p.text('PARTICIPANT ID',25,43,40,3.5,size=7,minimum=7,font='PremiumBold',colour='#806323')
        p.text(card['enrollment'].participant.full_name,5,49,80,16,size=19,minimum=8,font='PremiumSerif',colour=GREEN,include_font_bounds=True)
        p.text('CAMP CLASS',6,66,34,3,size=7,minimum=7,align=0)
        p.text(card.get('class_name') or 'Awaiting assignment',6,69.5,35,9,size=11,minimum=7,font='PremiumBold',align=0)
        p.box(44.8,66,.35,11,GOLD)
        accent = card.get('house_colour')
        if card.get('house_assigned') and isinstance(accent, str) and re.fullmatch(r'#[0-9a-fA-F]{6}', accent):
            p.box(48,65,36,.7,accent,radius=.2)
        p.text('HOUSE',48,66,36,3,size=7,minimum=7,align=0)
        p.text(card['house'],48,69.5,36,9,size=11,minimum=7,font='PremiumBold',align=0)
        x,t,size = QR
        p.box(x-.8,t-.8,size+1.6,size+1.6,'#ffffff',GOLD,radius=1.5)
        qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M,box_size=12,border=4)
        qr.add_data(card['verification_url']);qr.make(fit=True)
        image = io.BytesIO();qr.make_image().save(image,format='PNG')
        pdf.drawImage(ImageReader(io.BytesIO(image.getvalue())),x*mm,(130-t-size)*mm,size*mm,size*mm)
        bottom = pdf.beginPath()
        bottom.moveTo(*pt(2,114));bottom.curveTo(*pt(30,123),*pt(62,122),*pt(88,114))
        bottom.lineTo(*pt(88,128));bottom.lineTo(*pt(2,128));bottom.close()
        pdf.setFillColor(p.colour(GREEN));pdf.setStrokeColor(p.colour(GOLD));pdf.setLineWidth(.6*mm)
        pdf.drawPath(bottom,stroke=1,fill=1)
        expiry = getattr(card.get('issue'),'expires_at',None)
        p.text('Valid until '+expiry.strftime('%d %b %Y') if expiry else 'Validity verified by QR',6,122,78,5,size=9,minimum=8,colour=IVORY,font='PremiumSans')
        if card.get('synthetic') is True:
            p.text('SYNTHETIC - NOT A VALID ID',4,113,82,3,size=6,minimum=6)
        pdf.setStrokeColor(p.colour('#777777'));pdf.setLineWidth(.25)
        for cx,cy in [(0,0),(width,0),(0,height),(width,height)]:
            dx,dy=(-1 if cx==0 else 1),(-1 if cy==0 else 1)
            pdf.line(cx+dx*mm,cy,cx+dx*2.5*mm,cy)
            pdf.line(cx,cy+dy*mm,cx,cy+dy*2.5*mm)
        pdf.restoreState()
    pdf.save()
    return output.getvalue()
