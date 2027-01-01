from base64 import b64encode
from decimal import Decimal
from io import BytesIO
from unittest import skipUnless
from unittest.mock import patch
import shutil

from django.test import SimpleTestCase
from openpyxl import Workbook
from reportlab.pdfgen.canvas import Canvas

from .exam_bulk_marks import read_rows
from .exam_compiled_import import compiled_headers, parse_metadata, suggested_matches
from .exam_subjects import DEFAULT_SCALE, weighted_grade, rank_rows
from .test_exam_bulk_marks import encode_csv, encode_book
from . import test_exam_results


class WeightedCalculationTests(SimpleTestCase):
    def test_paper_sections_are_not_double_counted(self):
        weights = {"paper:1":"50", "manual:Quran":"30", "manual:Fiqh":"20"}
        parts = [{"weight_key":"paper:1","marks":"40","total":"45"},
                 {"weight_key":"paper:1","marks":"41","total":"45"},
                 {"weight_key":"manual:Quran","marks":"80","total":"100"},
                 {"weight_key":"manual:Fiqh","marks":"25","total":"50"}]
        self.assertEqual(weighted_grade(parts,weights,DEFAULT_SCALE), ("79","A"))
        self.assertEqual(sum(Decimal(p["contribution"]) for p in parts),Decimal(79))
        parts[3]["marks"] = None
        self.assertEqual(weighted_grade(parts,weights,DEFAULT_SCALE),(None,None))

    def test_ties_and_pending(self):
        rows = [{"participant":str(i),"name":str(i),"released":False,"ready":score is not None,"result":{"score":score}}
                for i,score in enumerate(["80",None,"95","95"])]
        ranked = rank_rows(rows,1,lambda *_:"preview")
        self.assertEqual([r["result"].get("position") for r in ranked], [1,1,3,None])

    def test_class_sheet_selected_and_formulas_not_executed(self):
        book = Workbook()
        book.active.title = "Dawah"
        book.active.append(["Camper","CBT raw","CBT max","Quran /100","Final /100","Grade","Position"])
        book.active.append(["Synthetic Camper",81,90,80,"=1+1","A",1])
        book.create_sheet("Summary").append(["Not a class"])
        rows = read_rows("xlsx",encode_book(book),compiled_class="Da’wah")
        self.assertEqual(rows[1][4],"")
        components = [{"id":"q","name":"Qur’an Oral","subject":"Qur’an","total":"100"}]
        _,scores,meta=compiled_headers(rows[0],components)
        self.assertEqual(rows[1][scores["q"]],"80")
        self.assertEqual(parse_metadata(meta,lambda col:rows[1][col])["cbt"],"81")
        self.assertEqual(suggested_matches("Hassan Abdullah",{1:"Abdullah Hassan",2:"John Smith"})[0],1)
        self.assertEqual(suggested_matches("محمد",{1:"Muhammad",2:"John Smith"})[0],1)

    @skipUnless(shutil.which("tesseract"), "Local OCR executable not installed")
    def test_local_image_ocr(self):
        from PIL import Image, ImageDraw, ImageFont
        image=Image.new("RGB",(1000,220),"white")
        draw=ImageDraw.Draw(image)
        font=ImageFont.truetype("DejaVuSans.ttf",30)
        for y,name,score in [(20,"Camper name","Score"),(90,"Synthetic Camper","16"),(160,"Another Camper","0")]:
            draw.text((30,y),name,font=font,fill="black")
            draw.text((700,y),score,font=font,fill="black")
        output=BytesIO()
        image.save(output,format="PNG")
        rows=read_rows("png",b64encode(output.getvalue()).decode())
        self.assertEqual(rows,[["Camper name","Score"],["Synthetic Camper","16"],["Another Camper","0"]])

    def test_ranked_pdf_preserves_blank_and_zero(self):
        output=BytesIO()
        page=Canvas(output)
        page.drawString(40,780,"Tahdheeb Lower")
        for x,v in [(40,"Pos."),(85,"Camper"),(270,"CBT /50"),(350,"Quran /100"),(430,"Final /100"),(520,"Grade")]:
            page.drawString(x,750,v)
        for x,v in [(40,"—"),(85,"Synthetic Camper"),(280,"0"),(365,"—"),(440,"Pending"),(530,"—")]:
            page.drawString(x,730,v)
        page.save()
        rows=read_rows("pdf",b64encode(output.getvalue()).decode(),compiled_class="Tahdheeb Lower")
        self.assertEqual(rows[1][2],"0")
        self.assertEqual(rows[1][3],"")


class CompiledResultTests(test_exam_results.CombinedExamTests):
    test_gradebook_identity_zero_release_snapshot_and_reports = None
    test_remote_unheld_never_activates_or_publishes = None
    test_single_paper_private_print_and_hold = None
    test_portal_cannot_access_another_booking_or_gradebook = None

    @patch("dic.exams.exchange")
    def test_compiled_preview_lock_preserve_and_publish_existing_pipeline(self, exchange):
        exchange.side_effect=self.partner
        self.promote()
        config=self.send("configure",papers=[37],oral=[{"name":"Qur’an Oral","subject":"Qur’an","kind":"Oral","total":"100"}],
                         subject_mode=True,mapping_confirmed=True,grade_scale=DEFAULT_SCALE,
                         grading_mode="weighted",paper_mappings={"37":{"combined":True,"label":"Combined CBT"}},
                         component_weights={"paper:37":"50","manual:Qur’an Oral":"50"},paper_maxima={"37":"60"})
        self.assertEqual(config.status_code,200,config.content)
        key=config.json()["oral_components"][0]["id"]
        pk=str(self.item.participant_id)
        name=self.item.participant.full_name
        rows=[["Camper UUID","Camper","CBT raw","CBT max","Quran /100","Final /100","Grade","Position","Remarks"],
              [pk,name,40,60,80,75,"A",1,"Reviewed"]]
        body={"group":self.group.pk,"version":1,"components":[key],"mode":"compiled","strategy":"preserve","format":"csv","content":encode_csv(rows)}
        def submit(action, **extra):
            return self.client.post(self.staff_path+"bulk/",{**body,"action":action,**extra},content_type="application/json")
        preview=submit("preview")
        self.assertEqual(preview.status_code,200,preview.content)
        data=preview.json()
        self.assertEqual(data["errors"],[])
        self.assertEqual(data["rows"][0]["compiled"]["calculated_score"],"73.33")
        self.assertTrue(data["rows"][0]["compiled"]["warnings"])
        self.assertEqual(submit("save", token=data["token"],confirmed=True,strategy="recalculate").status_code,400)
        self.assertEqual(submit("save", token=data["token"],confirmed=True).status_code,200)
        row=next(r for r in self.get().json()["rows"] if r["participant"]==pk)
        self.assertEqual(row["result"]["score"],"75")
        self.assertEqual(row["result"]["position"],1)
        self.assertEqual(row["result"]["components"][0]["marks"],"40")
        self.assertEqual(self.camper_send("combined_report").status_code,404)
        self.assertEqual(self.send("release",2,confirmed=True,previews={pk:row["preview"]}).status_code,200)
        self.assertEqual(self.camper().json()["combined"]["result"]["score"],"75")
        self.assertNotIn("import_review",self.camper().json()["combined"]["result"])
        self.assertEqual(self.camper_send("combined_report").status_code,200)

    @patch("dic.exams.exchange")
    def test_alias_saved_only_after_confirmation(self, exchange):
        exchange.side_effect=self.partner
        self.promote()
        setup=self.send("configure",papers=[],oral=[{"name":"Oral","total":"20"}])
        key=setup.json()["oral_components"][0]["id"]
        pk=str(self.item.participant_id)
        def post(version,action,rows,**extra):
            return self.client.post(self.staff_path+"bulk/",{"group":self.group.pk,"version":version,"components":[key],"action":action,"format":"csv","content":encode_csv(rows),**extra},content_type="application/json")
        uncertain=[["Camper","Score"],["Alternate Name","12"]]
        self.assertIsNone(post(1,"preview",uncertain).json()["token"])
        confirmed=[["Camper","Score","Camper UUID","Confirmed source name"],[self.item.participant.full_name,"12",pk,"Alternate Name"]]
        preview=post(1,"preview",confirmed).json()
        self.assertEqual(preview["errors"],[])
        self.assertEqual(post(1,"save",confirmed,confirmed=True,token=preview["token"]).status_code,200)
        self.assertTrue(post(2,"preview",[uncertain[0],["Alternate Name","13"]]).json()["token"])


class PremiumAcademicSheetTests(SimpleTestCase):
    def test_weighted_report_from_snapshot_is_comprehensive_and_single_page(self):
        from base64 import b64decode
        from copy import deepcopy
        from pypdf import PdfReader
        from .exam_report import combined_report

        parts = [
            {"name": "Combined CBT", "subject": "Combined CBT", "kind": "CBT", "marks": "81", "total": "90",
             "percentage": "90", "grade": "A", "weight": "50", "contribution": "45"},
            {"name": "Qur’an Oral", "subject": "Qur’an", "kind": "Oral", "marks": "86", "total": "100",
             "percentage": "86", "grade": "A", "weight": "30", "contribution": "25.8"},
            {"name": "Fiqh Oral", "subject": "Fiqh", "kind": "Oral", "marks": "50", "total": "50",
             "percentage": "100", "grade": "A", "weight": "20", "contribution": "20"},
        ]
        snapshot = {"report_version": 2, "grading_mode": "weighted", "score": "90.8", "percentage": "90.8",
                    "marks": "217", "total": "240", "grade": "A", "position": 1, "remarks": "Excellent",
                    "camper_id": "DIC-SYNTHETIC", "house": "ʿAbdullāh ibn Umm Maktūm",
                    "released_at": "2026-12-31T23:30:00+00:00", "report_reference": "DIC-2026-SYNTHETIC",
                    "components": parts, "grade_scale": DEFAULT_SCALE,
                    "subjects": [{"name": c["subject"], "marks": c["marks"], "total": c["total"],
                                  "score": c["percentage"], "grade": c["grade"]} for c in parts]}
        row = {"name": "Synthetic Camper", "released": True, "result": snapshot}
        original = deepcopy(row)
        for private in (False, True):
            response = combined_report([row], "Da’wah", 2026, private=private, individual=True)
            self.assertEqual(response["Cache-Control"], "private, no-store")
            raw = b64decode(response.data["pdf"])
            self.assertIn(b"/Image", raw)
            reader = PdfReader(BytesIO(raw))
            self.assertEqual(len(reader.pages), 1)
            text = reader.pages[0].extract_text()
            for value in ("Academic Performance Report", "The Outliers", "Synthetic Camper",
                          "DIC-SYNTHETIC", "Class", "CLASS POSITION", "90.8 / 100",
                          "Combined CBT", "Qur’an Oral", "Fiqh Oral", "25.8", "Excellent",
                          "Grading scale", "DIC-2026-SYNTHETIC", "01 January 2027",
                          "Akanbi Abdulbasit", "Abdullah Salman", "Programmes Director", "Camp Director", "RELEASED"):
                self.assertIn(value.casefold(), text.casefold())
            self.assertNotIn("DRAFT", text)
        self.assertEqual(row, original)
        # An official report must not be implied by a preview with pending marks.
        draft = deepcopy(row)
        draft["released"] = False
        draft["result"].update(score=None, percentage=None, grade=None, position=None, marks=None,
                               total=None, report_reference=None, released_at=None, remarks=None)
        draft["result"]["components"][1].update(marks=None, percentage=None, grade=None, contribution=None)
        text = PdfReader(BytesIO(b64decode(combined_report([draft], "Da’wah", 2026, private=True,
                                                           individual=True).data["pdf"]))).pages[0].extract_text()
        self.assertIn("DRAFT", text)
        self.assertIn("Pending", text)
        self.assertIn("Not issued", text)
        self.assertNotIn("OFFICIAL ACADEMIC REPORT SHEET", text.upper())

    def test_signature_configuration_is_private_edition_scoped_and_release_only(self):
        import os
        from PIL import Image
        from .exam_report import _programme_signature
        synthetic = BytesIO()
        Image.new("RGBA", (16, 12), (20, 30, 80, 128)).save(synthetic, "PNG")
        value = b64encode(synthetic.getvalue()).decode("ascii")
        with patch.dict(os.environ, {"DIC2026_PROGRAMMES_SIGNATURE_B64": value}):
            self.assertEqual(_programme_signature(2026, True).read(), synthetic.getvalue())
            self.assertIsNone(_programme_signature(2026, False))
            self.assertIsNone(_programme_signature(2027, True))
        with patch.dict(os.environ, {"DIC2026_PROGRAMMES_SIGNATURE_B64": "invalid!!"}):
            self.assertIsNone(_programme_signature(2026, True))
        with patch.dict(os.environ, {"DIC2026_PROGRAMMES_SIGNATURE_B64": ""}):
            self.assertIsNone(_programme_signature(2026, True))
