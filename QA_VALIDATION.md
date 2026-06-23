# Data Validation & QA Record — Facility Assessment Snapshot

This document records how the raw CMS data was sourced, mapped to the report's clean labels,
and **validated for correctness without corruption** — the QA question at the center of this
project. It is the data-quality companion to the technical README.

- **Reference facility:** Kendall Lakes Healthcare and Rehab Center — **CCN 686123** (Miami, FL)
- **Data release validated against:** CMS processing date **2026-05-01**
- **Schema authority:** *NH_Data_Dictionary* (Nursing Home Care Compare Consolidated Data
  Dictionary, Feb 2026) — referenced by table number throughout.

---

## 1. Validation approach

1. **Source of truth = the data dictionary, not the sample PDF.** Every field was mapped by
   confirming its column name, measure code, resident type, and unit against the
   NH_Data_Dictionary — *not* by pattern-matching the provided sample, which is a stale layout
   mock (see §6).
2. **Type & unit discipline.** Percentages and per-1,000 rates are formatted differently and
   never interchanged; CCNs are treated as strings (leading zeros preserved).
3. **Reconciliation.** The full pipeline was run end-to-end against the reference facility and
   a second facility in another state, and the outputs were checked value-by-value (§5).
4. **Fail safe, not silent.** Missing/blank/suppressed values render as `N/A` rather than 0 or
   a broken cell; a blank is never treated as a real zero (§4, §7).

---

## 2. Data sources & join keys

| Dataset | ID | Dict. table | Role | Join key |
|---|---|---|---|---|
| Provider Information | `4pq5-n9py` | Table 2 | Name, address, beds, star ratings | `cms_certification_number_ccn` |
| Medicare Claims Quality Measures | `ijh5-nb2v` | Table 12 | Facility hospitalization/ED scores | `cms_certification_number_ccn` |
| State and US Averages | `xcdc-v8bm` | Table 3 | National + state benchmarks | `state_or_nation` (`NATION` / state) |

One lookup resolves to: **1** provider row + **4** claims rows + **1** NATION row + **1** state row.

---

## 3. Field-level validation matrix

| Report field | Source field (dataset) | Transform | Validation check |
|---|---|---|---|
| Name of Facility | `provider_name` (4pq5-n9py) | Title-case; manual override wins | Matches Care Compare display name; override path confirmed not to touch branding |
| Location | `provider_address`,`citytown`,`state`,`zip_code` | Compose + title-case | Components present and ordered; ZIP preserved as string |
| Census Capacity | `number_of_certified_beds` | — | Integer; non-negative |
| Current Census | *manual* (default = `average_number_of_residents_per_day`) | round | Per brief = manual; default is editable |
| Overall / Health / Staffing / Quality | `overall_rating` / `health_inspection_rating` / `staffing_rating` / `qm_rating` | — | Integer 1–5 or `N/A` |
| Hospitalization & ED (12 lines) | claims `adjusted_score` + averages columns | format by unit | See §4 |
| EMR, Type of Patient, Prev. Coverage/Performance, Medical Coverage | *manual* | — | Not present in CMS — operator inputs by design |

---

## 4. The 12 hospitalization/ED metrics — mapping validation

`STR` → **Short Stay**, `LT` → **Long Stay**, confirmed via the claims dataset's
`resident_type` field (Table 12). Facility value = **`adjusted_score`** (the risk-adjusted
value Care Compare displays). Benchmarks read from the matching column of the averages dataset
(Table 3). Units verified per measure (Table 12): codes 521/522 are **percentages**, codes
551/552 are **rates per 1,000 long-stay resident-days**.

| Code | Clean label | `resident_type` | Unit | Averages column (Table 3) |
|---|---|---|---|---|
| 521 | Short Term Hospitalization | Short Stay | % | `percentage_of_short_stay_residents_who_were_rehospitalized__1d02` |
| 522 | STR ED Visit | Short Stay | % | `percentage_of_short_stay_residents_who_had_an_outpatient_em_d911` |
| 551 | LT Hospitalization | Long Stay | per 1,000 | `number_of_hospitalizations_per_1000_longstay_resident_days` |
| 552 | LT ED Visit | Long Stay | per 1,000 | `number_of_outpatient_emergency_department_visits_per_1000_l_de9d` |

---

## 5. Reconciliation — CCN 686123 (release 2026-05-01)

**Identity & ratings** (raw → rendered):

| Field | Raw value | Rendered |
|---|---|---|
| Provider name | `KENDALL LAKES HEALTHCARE AND REHAB CENTER` | Kendall Lakes Healthcare And Rehab Center |
| Location | `5280 SW 157 AVENUE`,`MIAMI`,`FL`,`33185` | 5280 Sw 157 Avenue, Miami, FL 33185 |
| Certified beds | `150` | 150 |
| Avg residents/day | `142.4` | 142 (Current Census default) |
| Overall / Health / Staffing / Quality | `5` / `5` / `2` / `5` | 5 / 5 / 2 / 5 |

**Hospitalization/ED** (facility `adjusted_score` vs benchmarks; lower is better):

| Measure | Facility (raw → shown) | National | State (FL) | Flag |
|---|---|---|---|---|
| Short Term Hospitalization | 25.575578 → **25.6%** | 23.9% | 26.2% | ▲ above national (worse) |
| STR ED Visit | 8.094575 → **8.1%** | 12.0% | 9.2% | ▼ below national (better) |
| LT Hospitalization | 2.752503 → **2.75** | 1.90 | 2.15 | ▲ above national (worse) |
| LT ED Visit | 0.910105 → **0.91** | 1.80 | 1.16 | ▼ below national (better) |

All four measures returned an empty `footnote_for_score` for this facility (i.e., not
suppressed) — values are reportable. Risk-adjustment sanity check (Table 12): for code 522 the
observed (7.66) is below expected (10.58), giving an adjusted score (8.09) between them, which
is the expected behavior of the CMS risk model.

---

## 6. Known data caveats (raised proactively)

- **Live data ≠ the sample PDF.** The provided Kendall Lakes PDF is a layout mock with stale
  numbers (e.g., it shows Overall = 1 and 120 beds; the live release shows **5** and **150**).
  The app renders live data and was validated against the dictionary, not the mock. Each report
  footnotes the CMS `processing_date` for traceability.
- **Snapshot, not real-time.** Claims measures cover a fixed window (here `20241001–20250930`)
  and refresh on a CMS schedule; figures will move between releases.
- **Adjusted vs observed.** We surface the **adjusted** (risk-adjusted) score to match Care
  Compare, not the raw observed rate — important when comparing facilities of differing acuity.

---

## 7. Edge cases & boundary tests

| Case | Expected handling | Result |
|---|---|---|
| Malformed CCN (`abc`, `12`) | Rejected before any request, with guidance | ✅ |
| Valid-format but non-existent CCN (`000000`) | Empty result set → "no facility found" message | ✅ |
| Leading-zero CCN (e.g., `015009`, AL) | Treated as string; zero preserved; lookup succeeds | ✅ |
| Missing individual field | Renders `N/A`, layout intact (never `0`/blank cell) | ✅ |
| Suppressed/footnoted measure (`footnote_for_score`) | Currently renders `N/A` | ⚠️ reason not yet surfaced (see §8) |
| CMS API/network failure | Friendly retry message; no crash | ✅ |
| Chart/Word CDN unavailable | Guarded; report still renders/exports degrade gracefully | ✅ |

---

## 8. Residual risks & next steps

- **Surface suppression reasons.** Read `footnote_for_score` and the dictionary's footnote
  codes (Table 15 — e.g., **9** = too few residents to report, **10** = not submitted,
  **7** = suppressed by CMS) to show *why* a value is `N/A` rather than a bare `N/A`.
- **Automated regression tests.** Promote the manual reconciliation in §5 into a small test
  suite over the field mapping + a proxy smoke test.
- **Expand coverage.** Additional CMS quality measures and a facility-name search are natural
  extensions.
