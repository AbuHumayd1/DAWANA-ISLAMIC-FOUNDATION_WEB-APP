# Recitation source

Ḥafṣ text and line data adapted from [quran-ws/quran-text](https://github.com/quran-ws/quran-text), npm @quran.ws/text 0.1.0, CC BY 4.0 (LICENSE). The packaged UthmanicHafs-v-3.0.ttf is served unchanged for display. Publisher of the underlying script is the King Fahd Glorious Qur’an Printing Complex. The package reconstructs text lines from the document and reports matching all 6,236 ayah line spans against hafsData_v2-0.csv. No endorsement implied.

verses.json stores one row per ayah in reading order with juz number, key, first page and pairs of absolute line index and word array. Words use Word.render(true) with the package’s ayah marker appended to the final word. Surah titles and unnumbered basmalahs are excluded. Each passage starts and ends on ayah boundaries within one surah. A partially occupied first or last line counts as one. Check line layout and recitation suitability against the camp edition before competition.

Cross-check against quran-meta 7.1.0 (Ḥafṣ) showed different juz assignments for 3:92 and 9:93. Passages touching either verse are excluded. Page assignments differed for 56 verses, so the interface identifies passages by surah and ayah. Line counts use only the bundled layout. These checks do not amount to a human review of Arabic text, pronunciation, or suitable places to start and stop.
