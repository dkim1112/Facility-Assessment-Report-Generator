# INFINITE — Facility Assessment Snapshot

A lightweight web app for Medelite's **INFINITE** platform. Enter a skilled-nursing
facility's **CCN (CMS Certification Number)**, pull live public data from the CMS
Provider Data Catalog, combine it with manual operational inputs, and download a
clean, print-ready **PDF** report.

**Verification CCN:** `686123` — Kendall Lakes Healthcare and Rehab Center (FL)

---

## What it does (MVP)

- **Dynamic CCN lookup** — enter any valid 6-digit CCN to fetch that facility.
- **CMS data engine** — pulls location, certified beds, and the four star ratings.
- **Manual operational inputs** — EMR, Current Census, Type of Patient, Previous
  Coverage from Medelite (Yes/No), Previous Provider Performance, Medical Coverage.
- **One-click PDF & Words export** — branded, print-ready, with a clickable Medicare Care
  Compare source link built from the dynamic CCN.

### Bonus features included

- **All 12 Hospitalization / ED metrics** — the four claims-based measures (short-
  and long-stay hospitalization and ED visits) plus their **national** and **state**
  averages, programmatically renamed from CMS's verbose labels to the clean report
  labels.
- **Word (.docx) export** — a second download button produces an editable Word
  document with the same branded layout and clickable source link as the PDF.
- **Responsive comparison charts** — two grouped bar charts (Chart.js) plot the
  facility against national and state benchmarks; short-stay (%) and long-stay
  (per-1,000) are split because the units differ.
- **Advanced error handling** — invalid CCN format, facility-not-found, and API/
  network failures are each surfaced with a specific, friendly message; missing data
  fields fall back to `N/A` rather than breaking the layout.
- **Custom design polish** — TailwindCSS

---

## Architecture & tech stack

| Layer     | Choice                                            | Why                                                                                                                                                                                                                                                                     |
| --------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Front-end | **Vanilla HTML/JS** (no framework)                | The app is "fetch JSON → fill a template → export a file." No routing, auth, or client-side state machine. Vanilla keeps the logic readable top to bottom; a framework would be overhead for one screen.                                                                |
| Styling   | **Tailwind CSS v3**, compiled at build time       | A real production build (`npx tailwindcss --minify`) scans the page and ships only the ~15 KB of CSS actually used. Not the Play CDN (which is dev-only). Custom theme tokens live in `tailwind.config.cjs`; component classes and JS-driven states in `src/input.css`. |
| PDF       | **jsPDF** + **jspdf-autotable** (CDN)             | Generates the report fully client-side and triggers a direct browser download — no server render step.                                                                                                                                                                  |
| Word      | **docx** v8.5.0 UMD (CDN)                         | Builds a real OOXML `.docx` in-browser via `Packer.toBlob`. (The `.js` UMD build is used deliberately — the newer `.cjs` build is served as `application/node`, which `nosniff` browsers refuse to execute as a script.)                                                |
| Charts    | **Chart.js** 4.4.1 (CDN)                          | Responsive grouped bar charts; loaded with a `typeof Chart` guard so the report still renders if the CDN is unreachable.                                                                                                                                                |
| Proxy     | **Serverless function** (`/api/cms.js`, Node 18+) | **Required because of CORS** — see below.                                                                                                                                                                                                                               |
| Hosting   | **Vercel**                                        | Runs the Tailwind build, serves the static page from `public/`, and runs the `/api` function — one origin, one free deploy.                                                                                                                                             |

### Why the proxy is needed

The CMS **provider-data** API (`https://data.cms.gov/provider-data/...`) has the
nursing-home star ratings, claims measures, and state averages we need, but it does
**not** allow browsers to call it directly. If the front end tries to `fetch()` it,
the browser blocks the request because the CMS response does not include the CORS
headers the browser expects.

The workaround is a small **same-origin proxy** (`/api/cms.js`). The page calls our
own `/api/cms?endpoint=...` route, the server fetches the CMS data on our behalf, and
then sends the JSON back to the browser. The proxy only allows the CMS datastore-query
path, so it stays narrow and does not turn into a general-purpose relay.

---

## Data sources & field mapping

All data comes from the **CMS Provider Data Catalog** datastore-query API:

| Dataset                          | ID          | Used for                                                           |
| -------------------------------- | ----------- | ------------------------------------------------------------------ |
| Provider Information             | `4pq5-n9py` | Name, address, certified beds, 4 star ratings                      |
| Medicare Claims Quality Measures | `ijh5-nb2v` | Facility hospitalization/ED scores (measure codes 521/522/551/552) |
| State US Averages                | `xcdc-v8bm` | National + state benchmark rows                                    |

**Report field mapping:**

| Report field                                                      | Source                                                                              | Notes                                                                  |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Name of Facility                                                  | CMS `provider_name` + manual override                                               | Override wins if provided                                              |
| Location                                                          | CMS `provider_address`, `citytown`, `state`, `zip_code`                             | Title-cased                                                            |
| EMR                                                               | Manual                                                                              | —                                                                      |
| Census Capacity                                                   | CMS `number_of_certified_beds`                                                      | —                                                                      |
| Current Census                                                    | Manual                                                                              | Pre-filled with CMS `average_number_of_residents_per_day` as a default |
| Type of Patient                                                   | Manual                                                                              | —                                                                      |
| Previous Coverage from Medelite                                   | Manual                                                                              | Yes/No dropdown                                                        |
| Previous Provider Performance                                     | Manual                                                                              | —                                                                      |
| Medical Coverage                                                  | Manual                                                                              | —                                                                      |
| Overall / Health Inspection / Staffing / Quality of Resident Care | CMS `overall_rating` / `health_inspection_rating` / `staffing_rating` / `qm_rating` | 1–5                                                                    |
| Hospitalization & ED (12 lines)                                   | CMS claims + averages                                                               | See below                                                              |

**The 12 hospitalization/ED metrics** — `STR` → Short-Stay, `LT` → Long-Stay. Facility
value = the claims measure's `adjusted_score` (the value Care Compare displays):

| Measure code | Clean label                | National avg column                                                | State avg column  | Unit     |
| ------------ | -------------------------- | ------------------------------------------------------------------ | ----------------- | -------- |
| 521          | Short Term Hospitalization | `percentage_of_short_stay_residents_who_were_rehospitalized__1d02` | (same, state row) | %        |
| 522          | STR ED Visit               | `percentage_of_short_stay_residents_who_had_an_outpatient_em_d911` | (same, state row) | %        |
| 551          | LT Hospitalization         | `number_of_hospitalizations_per_1000_longstay_resident_days`       | (same, state row) | per 1000 |
| 552          | LT ED Visit                | `number_of_outpatient_emergency_department_visits_per_1000_l_de9d` | (same, state row) | per 1000 |

National vs. state averages come from the same `xcdc-v8bm` columns, selected via the
`state_or_nation` row (`NATION` vs. e.g. `FL`).

---

## How I built this

I used an AI coding assistant while building the project, but I treated it like a helper,
not a replacement for thinking. I made the calls on scope, design, and architecture, and I
used the assistant to move the implementation along faster.

**What I handled:**

- Read the brief and the `NH_Data_Dictionary`, then decided what the MVP needed to include.
- Chose the main architecture: CMS requests go through a serverless proxy, the front end
  stays framework-free, and Tailwind is compiled at build time instead of shipped from the
  Play CDN.
- Set the visual direction so the app feels like an internal ops tool instead of a template.
- Checked the finished output against the sample facility, the live CMS data, and the
  submission requirements.

**What the AI assistant helped with:**

- Wrote a lot of the front-end code, the proxy, and the export logic from the direction I
  gave it.
- Helped spot the CMS CORS issue and the difference between the live data and the sample PDF.
- Drafted parts of this README, which I then edited down.

Essentially, the assistant saved time, but the actual decisions and the final responsibility.

---

## Run locally

Node 18+. Two options:

```bash
npm install
npm run build         # compiles public/assets/app.css

# A) full app incl. the /api proxy (recommended):
npm i -g vercel
vercel dev            # http://localhost:3000  — serves public/ + /api/cms

# B) design preview only: open public/index.html in a browser
#    (UI + styling render; live lookups need the proxy, so use A to test data)
```

---
