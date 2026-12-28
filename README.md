# JournalLens

**Journal rank, impact and author order from official sources only.**
<img src="icons/icon128.png" width="72" align="right">

A Chrome / Edge extension by **Dr. Mohammed Tawfik** · [kmkholm.github.io](https://kmkholm.github.io/) · kmkhol01@gmail.com

| What you see | Where it comes from |
|---|---|
| CiteScore, category rank (#rank/total), percentile, Scopus quartile Q1–Q4 | Scopus (Elsevier), read live |
| Indexed in Scopus / inactive / discontinued by Scopus, coverage years, publisher | Elsevier's official Scopus source title list, bundled with the extension |
| Web of Science Core Collection index (SCIE / SSCI / AHCI / ESCI) | Clarivate Master Journal List |
| Journal Impact Factor, JIF quartile, category, edition | The official JCR export you import (CSV) |
| Conference rank (A*, A, B, C) | CORE / ICORE conference portal |
| Author order (first, last, corresponding, your position) | Crossref (publisher deposit) and the publisher page |

SJR is not used. No account, subscription or API key is needed.

## Install (Chrome or Edge, 1 minute)
1. Download **JournalLens.zip** from the [latest release](https://github.com/kmkholm/JournalLens/releases/latest)
   and extract it. (With the green **Code → Download ZIP** button the folder is called `JournalLens-main`.)
2. Open `chrome://extensions` (Edge: `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder that **directly contains `manifest.json`**.
   If the browser says *"Manifest file is missing or unreadable"*, you picked the outer folder: open it and choose the folder inside.
4. A Settings page opens with a **Connection check**. Every row should say *Working*.
5. Pin the JournalLens icon from the puzzle-piece menu.

Keep the extracted folder where it is: the browser loads the extension from it every time it starts.

> **Tabs that open by themselves.** While it works, JournalLens may open one or more tabs in the background
> (`scopus.com` and `mjl.clarivate.com`) and close them again after a few seconds. This is intended: each answer is read
> from the official page itself, so that the quartile and the Web of Science index shown are the correct ones. Nothing is
> typed or changed on those pages, and no account is used.

### التثبيت بالعربية
1. نزّل الملف **JournalLens.zip** من صفحة [آخر إصدار](https://github.com/kmkholm/JournalLens/releases/latest) ثم فك الضغط.
2. افتح `chrome://extensions` (في Edge: `edge://extensions`) وفعّل **Developer mode**.
3. اضغط **Load unpacked** واختر المجلد الذي يحتوي الملف `manifest.json` مباشرة. إذا ظهرت رسالة
   *Manifest file is missing* فقد اخترت المجلد الخارجي؛ افتحه واختر المجلد الذي بداخله.
4. تفتح صفحة الإعدادات وفيها **Connection check**؛ يجب أن تظهر كلمة *Working* أمام كل مصدر.
5. ثبّت أيقونة JournalLens من قائمة الإضافات. لا تحذف المجلد بعد التثبيت.

> **تنبيه: تبويبات تُفتح تلقائيًا.** أثناء العمل قد تفتح الإضافة تبويبًا أو أكثر في الخلفية (`scopus.com` و `mjl.clarivate.com`)
> ثم تغلقها بعد ثوانٍ. هذا مقصود: تُقرأ كل نتيجة من الصفحة الرسمية نفسها حتى يكون الربع (Q) وفهرسة Web of Science
> المعروضان صحيحين. لا يُكتب شيء في تلك الصفحات ولا يُستخدم أي حساب.

## If something does not appear
Open the extension's **Settings → Connection check → Run the check**. Each failed row says what to do. The usual case is
Scopus on a browser that has never opened it: JournalLens now opens the public Scopus Sources page once in a hidden tab
by itself; if a network blocks that, open [scopus.com/sources](https://www.scopus.com/sources.uri) once (no account
needed) and press **Refresh**. Until then, the indexing status (indexed / inactive / discontinued) still comes from the
bundled official list.

## Google Scholar (runs automatically)
- **Profile pages** (`scholar.google.com/citations?user=…`):
  - the whole publication list is loaded and analysed, not only the first 20 papers (can be switched off in Settings);
  - a badge row under every paper: Scopus quartile + CiteScore, WoS index, IF, CORE rank, author position, DOI;
  - a summary above the list: Q1–Q4 counts with share and citations, not in Scopus, conferences, preprints,
    SCIE/SSCI/ESCI/AHCI, JIF quartiles, CORE A*/A/B/C, first / last / sole author, Q1 as first author;
  - charts in the right-hand column: quartiles, papers per year by quartile, WoS, CORE ranks, author position;
  - click any number to filter the list; "Copy results" copies a table for Excel/Word;
  - quartile by the latest official CiteScore or by each paper's publication year.
- **Search and "Cited by" pages**: a badge row under every result and a summary bar on top
  (your own position appears when your name is saved in Settings).
- Works on every Google Scholar country domain and in any interface language.

How each Scholar paper is identified: its title is searched in Crossref and accepted only on an exact (or ≥95 % for long
titles) match within ±2 years; the DOI, ISSNs and full author list come from that record. Otherwise the journal name is
used only if it matches exactly one journal. Anything else is marked **Unresolved** — nothing is guessed.

## Speed
Results are cached for 30 days, so reopening a profile is instant. On a first analysis the pace follows the quota
Crossref announces in its answers, and Scopus requests are spaced. Crossref requests carry the developer's contact
address (Crossref's "polite" pool, which is faster); nothing about the person using the extension is sent.

## Article pages
Open any article (ScienceDirect, Springer, IEEE, MDPI, Wiley, T&F …) and click the icon, or search by ISSN, DOI or
journal name in the popup.

## Accuracy notes
- Scopus quartile uses the Scopus definition: Q1 = 75th–99th percentile, Q2 = 50–74, Q3 = 25–49, Q4 = 0–24.
- CiteScoreTracker (current year) changes monthly and is not the official value.
- "Discontinued by Scopus" means the title is on Elsevier's list of discontinued titles; "Inactive" means Scopus no
  longer adds new content (the title ceased, was renamed or merged).
- The bundled source list is dated in Settings → About. Elsevier does not offer CiteScore for all titles as one file,
  so CiteScore, rank and percentile are always read live (two requests per journal, cached for 30 days).
- The corresponding author is shown only when the publisher page marks it explicitly.
- CORE ranks computing conferences; a conference is matched only by exact acronym or a near-identical title.

## Updating the bundled Scopus list
`data/scopus-sources.tsv` is built from the *Source title list* that Elsevier publishes on
[its Scopus content page](https://www.elsevier.com/products/scopus/content) (`ext_list_<month>_<year>.xlsx`) with
`tools/build_db.py`:

```
python tools/build_db.py ext_list_Nov_2026.xlsx data
```

## License
Code: MIT © 2026 Dr. Mohammed Tawfik. Scopus source data © Elsevier B.V.; CiteScore is read from Scopus at run time.
