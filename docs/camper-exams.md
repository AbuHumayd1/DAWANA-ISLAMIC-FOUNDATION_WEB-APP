# Camper exams

Use this with Madaar institutional portal access. Dawana owns registration eligibility. Madaar owns the exam, attempt clock, answers and publication. No grades or credentials are copied into the Dawana database.

## Setup

1. Deploy the Madaar portal migration and endpoints first. Configure partner dic in MADAAR_PORTALS for the correct institution, active administrator and dedicated Quick Exam IDs. Use one Quick Exam per class and supervised cohort. Enable Quick access and open registration before the first participant starts. Set result visibility before approval.
2. Configure these server environment variables on Dawana. DIC_MADAAR_API and DIC_MADAAR_PLAYER are HTTPS origins without paths. DIC_MADAAR_KEY is the same high-entropy shared key as the dic entry in Madaar. Keep it out of browser variables. DIC_MADAAR_EXAMS is an array of allowed mappings. Example with illustrative IDs only

       [{"edition":4,"class":19,"exam":42,"title":"Da’wah final exam"}]

   Edition and class are Dawana CampEdition and AcademicClass primary keys. Exam is a Madaar Assessment primary key. Confirm all three before connecting an exam. Each exam must occur only once. Leave the list empty to disable access. Keep mappings while results are needed.
3. Use synthetic campers to verify that an unrelated booking, a different class and an ordinary official cannot read the records. Check registration in Operations → Exams as a system administrator. Confirm the roster before starting the first attempt.
4. In Camper World choose Exams, choose the title, register, then start. The full-page Madaar player displays instructions and asks the camper to begin. Done ends the exam session and returns to Dawana. Reopen the exam in the portal for the latest published result. The open detail checks every minute and when the tab becomes visible. Refresh retries after an outage. A new launch replaces an unused link. No second registration is required.
5. Publish or withhold results in Madaar. Operations → Exams shows the latest attempt and released marks, with browser printing and PDF saving. A downloaded copy cannot reflect later changes.

## Rollback

Remove mappings and disable partner access to stop new launches. Existing sessions keep their original deadlines. Use Madaar session revocation if required. Preserve assessment, candidate and registration records. Never log request bodies, launch URLs or signing keys.
