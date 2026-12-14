# UC students' joint letter — signature site

A small static site (GitHub Pages) with a Supabase database behind it.
Students read one joint letter to the University of Canterbury and the Teaching Council,
fill in a short form, sign with a finger, and submit.
The organiser logs in to `admin.html` to edit wording, settings and comments, and
prints the letter with the names and signatures from `report.html` (the same PDF goes to both).

## Files

| File | What it is |
| --- | --- |
| `index.html` | public page (form + signature) |
| `admin.html` | organiser page (needs the admin secret) |
| `report.html` | A4 report (letter, summary box, names and signatures), print → Save as PDF |
| `edit.html` | shared editing page: students improve the full letter together, section by section |
| `assets/config.js` | **the only file to edit**: Supabase URL, anon key, organiser details |
| `supabase/setup.sql` | paste once into the Supabase SQL Editor (tables, functions, initial wording) |

## Set-up (about 10 minutes)

1. **Supabase** → create a project (any name, region close to NZ, e.g. Sydney).
2. **SQL Editor** → New query → paste all of `supabase/setup.sql` → change the
   secret in STEP 1 at the top → **Run**. You should see "Success".
3. **Project Settings → Data API** → copy the *Project URL* and the *anon public* key
   (newer projects call it the *publishable* key).
4. Edit `assets/config.js` on GitHub (pencil icon) → paste both values → Commit.
   Also fill in `ORGANISER_EMAIL`.
5. Open the site: `https://<your-github-user>.github.io/<repo>/`. The admin page is
   `/admin.html`; log in with the secret from step 2.

## Shared editing page (`edit.html`)

* Anyone with the link can edit the full letter one section at a time (pencil button).
  The page asks for a name once; that name is shown beside the section and in the history.
* Everyone's page follows the others within a few seconds (it asks the database for the
  current state every 3 seconds): new text, who edited it, and who is editing right now.
* Each section has a comment button under the pencil, and "Add a comment" beside the editor's
  name. Comments need a name too (asked once) and close together with editing.
* Every change is kept. **History** shows what changed, the whole letter at that point,
  and can restore any earlier version.
* The sign-up page, the organiser page and the report always use the current text, so
  the PDF follows the edits.
* Edits made there never raise the letter version. If the meaning of the requests
  changes, the organiser saves the letter on `admin.html` with "Requests changed".
* Editing closes by itself when signatures close. The organiser can also lock it on
  `admin.html` (Summary and full letter → Shared editing page).
* Upgrading an existing database: paste the latest `supabase/setup.sql` again, leaving
  the STEP 1 placeholder as it is. Signatures, settings and the secret are kept.

## Privacy / security notes

* Row Level Security is on for every table and no policies exist, so nothing can be
  read or written except through the database functions.
* The public functions return only counts, wording, form settings and approved
  comments without names. Names, emails and signature images are returned only by
  the `admin_*` functions, each of which checks the admin secret first (stored as a
  salted hash inside the database, never in this repository).
* The anon key in `config.js` is designed to be public.
* Names typed on the shared editing page are public by design and are stored apart
  from the signatures. The editing functions never return signatories' names or images.
* Signature images are stored in the database (≤ 50 KB PNG each), not in a public bucket.

## Removing test entries

In the Supabase Table Editor open `signatures` and remove the test rows (their
signature images go with them), or tick `excluded` to keep a row but leave it out
of the count and the report.

To change the admin secret, run `setup.sql` again with a new value in STEP 1.
