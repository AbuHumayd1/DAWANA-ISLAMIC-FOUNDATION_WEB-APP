# Camper exams

Use this with Madaar institutional portal access. Dawana owns registration eligibility. Madaar owns the exam, attempt clock, answers and publication. No grades or credentials are copied into the Dawana database.

## Setup

1. Deploy the Madaar portal migration and endpoints first. Configure partner dic in MADAAR_PORTALS for the correct institution, active administrator and dedicated Quick Exam IDs. Use one Quick Exam per class and supervised cohort. Enable Quick access and approved class entry. Direct-entry Dawana campers do not require a second registration. Madaar still validates the exam schedule and signed class eligibility. Set result visibility before approval.
2. Configure these server environment variables on Dawana. DIC_MADAAR_API and DIC_MADAAR_PLAYER are HTTPS origins without paths. DIC_MADAAR_KEY is the same high-entropy shared key as the dic entry in Madaar. Keep it out of browser variables. DIC_MADAAR_EXAMS is an array of allowed mappings. Example with illustrative IDs only

       [{"edition":4,"class":19,"exam":42,"title":"Da’wah final exam"}]

   Edition and class are Dawana CampEdition and AcademicClass primary keys. Exam is a Madaar Assessment primary key. Confirm all three before connecting an exam. Each exam must occur only once. Leave the list empty to disable access. Keep mappings while results are needed.
3. Use synthetic campers to verify that an unrelated booking, a different class and an ordinary official cannot read the records. Check registration in Operations → Exams as a system administrator. Confirm the roster before starting the first attempt.
4. The system administrator opens Operations → Exams, selects the class exam, and chooses Open hall. Check attendees physically, then announce the five-digit code in the room only. New code invalidates the previous code; Close hall or Close new entry prevents additional shared-code admissions without interrupting active attempts. The code expires. Do not send it outside the hall or include it in printouts. Shared codes require manual supervision and are not physical-presence proof by themselves.
5. In Camper World, tap Enter exam beside the exam title. The signed entry link opens Madaar’s code screen directly, retaining the camper’s light/dark preference; no additional account sign-in or registration. Once the hall code is entered, the exam starts subject to Madaar’s existing policies. Results are on demand from the same tile, avoiding an extra status request before exam entry. Done returns to Dawana.
6. Publish or withhold results in Madaar. Operations → Exams shows the latest attempt and released marks, with browser printing and PDF saving. A downloaded copy cannot reflect later changes.

## Rollback

Remove mappings and disable partner access to stop new launches. Existing sessions keep their original deadlines. Use Madaar session revocation if required. Preserve assessment, candidate and registration records. Never log request bodies, launch URLs or signing keys.

### Combined class results (CBT + oral)

Operations → Exams → **Combined results**. Choose the camp class, tick its CBT papers and add oral assessments with maximum marks. Saving the configuration holds individual Madaar results; staff can still view actual graded scores and download a branded score PDF. Save oral marks per camper. A blank entry is missing, not zero; zero is an explicit mark. CBT scores are matched using the signed edition/participant subject digest rather than names.

**Review & release results** fetches the latest graded partner snapshot, verifies all selected CBT papers are held, previews complete rows and requires explicit confirmation. The system releases completed rows only, summing actual earned marks and possible marks, and keeps incomplete rows private. Previously released rows and assessment configuration are locked. Incomplete campers can be assessed and released later. Staff PDFs can include incomplete rows; the Camper Portal receives only that camper's released cumulative report. No score is published just by submitting an exam. A staff hold action cannot retract a score already seen.

Release order: deploy the Madaar private assessment-roster and result-policy contract first, then this Dawana version. Migration dic.0053_exam_programme creates two empty tables with no grants. The existing production guard refuses a pending schema; obtain explicit approval for the exact release commit before using the one-time non-promoting build with DAWANA_EXAM_PROGRAMME_APPROVAL=APPROVE-DAWANA-DIC2026-EXAM-PROGRAMME and DAWANA_EXAM_PROGRAMME_RELEASE_COMMIT equal to RENDER_GIT_COMMIT. Verify the sentinel 0053_TWO_EMPTY_TABLES_VERIFIED_NO_GRANTS; remove the one-time flags before the normal deployment. No ordinary migrate or production data change is needed.

### School report sheets and later assessments
Choose **Combined results → Assessment setup**. Select the paper and review canonical questions; give each inclusive question-number range a subject. A single range can span a whole paper. Every question must have one subject; imported headings are suggestions, never authority. The saved digest and stable question IDs must match the partner's exact question data and fully reconciled graded marks.

Use **+ Oral Fiqh**, **+ Oral Hadith**, **+ Oral Qur’an** or **+ Add assessment** to select oral, written or manual marks with configurable maximum marks. Multiple distinct assessments in a subject are summed. Grade bands A ≥70, B ≥60, C ≥50, D ≥45, E ≥40, F below 40 are configurable before first release. Overall score is total earned / total possible × 100; the results and reports include subject-level normalized marks and grades.

After first release, **Add later assessment** explicitly starts an additive revision, protects published marks and grade configuration and retains the previous published report until the revised complete result is explicitly released. Previous snapshots are stored in private mark history. Legacy drafts can be upgraded without losing marks; released snapshots are not silently recalculated.

No database migration: the existing programme paper JSON supports a legacy ID list or a versioned object with selected IDs, subject mappings, bands and assessment revision. Deploy the signed Madaar breakdown API first.


### Optional exam-only admission (no Camper Portal password)

In Operations → Exams, select the linked exam and enable **Exam-only entry** explicitly.
This holds individual CBT results in Madaar and Dawana. Copy the dedicated exam link
and share it with the intended cohort; once IDs have been physically verified, open
the hall and announce the current five-digit code. The camper enters their exact
printed DIC ID and code. The ID is the existing random enrollment identifier (not
a username, payment reference, name or account ID). Do not publish a roster of ID
numbers. The server applies verified-payment, lifecycle, enrollment, edition and
active-class checks; Madaar validates the live hall code and retains its existing
attempt and integrity safeguards. The one-use ticket is bound to the same signed
camper subject as portal entry, so results feed the existing private gradebook and
published combined report. It never authenticates the Camper Portal or grants
access to account information. Individual CBT results remain held.

The public endpoint accepts only JSON POST, has no session authentication, and
returns only the short-lived one-use ticket. The cross-origin exception is limited
to the exact production Madaar Pages origin on this one route and does not permit
credentials. Generic denials and durable IP/global/ID limits mitigate guessing;
the printed ID and shared hall code can still be forwarded. Invigilators must
verify actual identity and physical presence; do not treat a shared code as
proof of physical presence. Close the hall when admission is finished. Closing
new exam access disables exam-only opt-in too; re-enabling is explicit.
Already admitted attempts retain their established deadlines. No passwords or
existing marks are changed.

### Unified Academic Report Centre

The existing Operations → Exams → Combined results workspace is now the Academic
Report Centre. For a new subject report, the default overall score is the average
of normalized subject scores (equal subject weights). Advanced grade settings
can choose subject weights or assessment-type weights within each subject.
Existing saved legacy grading configurations and published snapshots are not
automatically converted. Save the setup explicitly; paper headings are proposed
automatically when every canonical question has a section, otherwise review
the original numbers. Refresh grades retrieves one signed roster per selected
paper; incomplete, unheld or unavailable grades never become zero.

Upload one to five scoresheets at a time (CSV, XLSX, DOCX single table, PDF
with extractable and separated text columns), each at most 512 KB. Select the
configured assessments; headers can use assessment names or subjects. Use a
printed camper ID, roster UUID, exact unique name or name and house. Review and
edit problematic extracted cells in the browser, then preview again before
saving. No fuzzy match is assigned automatically. A scanned or complex PDF
must be transcribed to a structured table first. Existing marks can be replaced
through a new reviewed import; blank cells never delete marks.

Download staff-only individual reports, a class summary, a selected-camper or
whole-class bundle of individual PDFs, or an Excel consolidated results sheet.
Release individual ready reports or all ready reports only after confirmation.
Withdraw explicitly with a reason before correcting previously published marks;
the original snapshot remains in private history and a subsequent release gets
a new reference. Any individual linked CBT score and PDF is withheld at the
Dawana camper gateway independently of the paper's remote policy. The released
cumulative snapshot is the sole camper-facing academic report. Existing Madaar
hold and exam recovery mechanisms remain in place. No new schema or dependency.

While the report workspace is open and idle, grades refresh every minute and on
window focus. Automatic refresh pauses during editing, configuration and import
review; if another administrator changes the programme version, refresh manually
to review it. Class performance shows averages of graded subjects and complete
reports only. Suggested name matches require a deliberate selection and a second
server-validated preview; they are never imported on similarity alone.

### Compiled result sheets and assessment weights

In Academic Report Centre, select the class, configure assessment subjects/types
(including Practical), then choose **Assessment percentages (total 100%)** to
allocate exact weights to each paper and manual assessment. A paper is weighted
once even if its reliable canonical question classifications provide multiple
subject grades. The **Use combined CBT only** option is explicit, server-validated
and does not infer subject scores. The one-paper DIC 2026 setup button offers
90/70/50 CBT maxima and the requested class weights for review before saving.
Existing published configurations remain locked.

Use **Import assessment results** → **Compiled class result sheet** to upload
the class-named worksheet from a multi-tab consolidated XLSX or class-separated
ranked text PDF. Select recalculation (default) or preservation of imported final
score/grade/position/remark. Cached spreadsheet formula results are reference
values only; raw mark/identity formulas are rejected, no formulas are executed.
The server shows conflicts against the signed Madaar roster and projected grade
and position; imported CBT marks cannot overwrite Madaar. Pending marks stay
pending, and an imported final cannot make an incomplete underlying assessment
ready for release. Imported final values stop applying if their evidence or
grading configuration changes. Confirm the signed, short-lived preview to save
private data, then use the existing explicit report release action.

Exact identity/confirmed aliases are resolved in the selected class; spelling,
reversed names, and Arabic/Latin phonetic suggestions are not automatically
assigned. The correction selector can associate an original alias with a
verified roster ID; its confirmed alias is retained in the mark history within
that class. Use pasted tabular names/marks or manual entry for uncertain scans.
JPEG, PNG and WebP OCR is local and requires the `tesseract` executable and
English training data on the backend host. The parser accepts clearly separated
header/columns only, with size and timeout limits, and always presents a review.
If unavailable or ambiguous, paste a transcribed table; scanned PDFs need
transcription or conversion to images. Legacy binary .doc/.xls are not supported.
No external OCR services are used.

Class rankings use competition ranking (1, 1, 3); incomplete records have no
rank. The class PDF includes each assessment, subject summaries, grade, position
and remark; Excel includes assessment raw/max columns and a separate Pending
sheet. Existing released snapshots are immutable, so earlier issued positions
are not silently changed when later results arrive. The same branded individual
PDF and Camper Portal download are used for all releases.
