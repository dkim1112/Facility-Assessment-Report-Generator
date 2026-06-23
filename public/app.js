/**
 * Main front-end for INFINITE.
 *
 * Flow: CCN in -> fetch CMS data -> build one report object -> show it on the
 * page -> export to PDF or Word.
 *
 * The file is split into small sections so it is easier to follow in an
 * interview.
 */
(function () {
  "use strict";

  /* =========================================================================
   * 1. SETUP
   * =======================================================================*/

  /**
   * CMS data goes through the local proxy because the CMS API blocks direct
   * browser calls.
   */
  const CMS_QUERY_PATH = "provider-data/api/1/datastore/query";
  const PROXY = "/api/cms";

  /** CMS dataset IDs used by the app. */
  const DATASET = {
    provider: "4pq5-n9py", // Provider Information (name, address, beds, star ratings)
    claims: "ijh5-nb2v", // Medicare Claims Quality Measures (hospitalization/ED scores)
    averages: "xcdc-v8bm", // State + US Averages (national & state benchmark rows)
  };

  /**
   * The four claims-based measures we surface. This table bridges the two
   * differently-shaped datasets: the claims data is long-format keyed by
   * `measure_code`, while the averages data is wide-format with one column
   * per measure. For each code we store:
   *   - kind:   "pct" (percentage) or "rate" (per-1,000) — drives formatting
   *   - avgCol: the matching column name in the averages dataset
   */
  const MEASURES = {
    521: {
      kind: "pct",
      avgCol:
        "percentage_of_short_stay_residents_who_were_rehospitalized__1d02",
    },
    522: {
      kind: "pct",
      avgCol:
        "percentage_of_short_stay_residents_who_had_an_outpatient_em_d911",
    },
    551: {
      kind: "rate",
      avgCol: "number_of_hospitalizations_per_1000_longstay_resident_days",
    },
    552: {
      kind: "rate",
      avgCol:
        "number_of_outpatient_emergency_department_visits_per_1000_l_de9d",
    },
  };

  /** The last facility we loaded. */
  let current = null;
  /** Chart.js instances, recreated on each lookup. */
  let charts = { str: null, lt: null };

  /* =========================================================================
   * 2. PAGE HOOKS
   * =======================================================================*/

  /** Small helper so we do not keep typing document.getElementById. */
  const $ = (id) => document.getElementById(id);

  /**
   * The logo lives on the page as a base64 image. We reuse the same bytes for
   * the exports so the branding stays consistent. If the image is missing, the
   * text version is used instead.
   */
  const LOGO = { dataUrl: null, bytes: null, w: 224, h: 51 };
  (function initLogo() {
    try {
      const src = ($("brandLogo") || {}).src || "";
      if (src.startsWith("data:")) {
        LOGO.dataUrl = src;
        LOGO.bytes = Uint8Array.from(atob(src.split(",")[1]), (c) =>
          c.charCodeAt(0),
        );
      }
    } catch (e) {
      /* keep the text fallback */
    }
  })();

  /* =========================================================================
   * 3. HELPERS
   * =======================================================================*/

  /**
   * Set the status line text and style.
   * @param {string} msg
   * @param {""|"loading"|"ok"|"error"} [state] - drives the color via [data-state] CSS.
   */
  function setStatus(msg, state) {
    const el = $("status");
    el.textContent = msg || "";
    if (state) el.dataset.state = state;
    else el.removeAttribute("data-state");
  }

  /** Turn CMS-style ALL-CAPS text into normal title case. */
  function titleCase(str) {
    if (!str) return "";
    return String(str)
      .toLowerCase()
      .replace(/\b([a-z])/g, (m, c) => c.toUpperCase());
  }

  /** Format a percentage value. */
  function fmtPct(v) {
    return v === null || v === undefined || v === "" || isNaN(+v)
      ? "N/A"
      : (+v).toFixed(1) + "%";
  }
  /** Format a per-1,000 rate value. */
  function fmtRate(v) {
    return v === null || v === undefined || v === "" || isNaN(+v)
      ? "N/A"
      : (+v).toFixed(2);
  }
  /** Pick the right number format for the measure type. */
  function fmtBy(kind, v) {
    return kind === "pct" ? fmtPct(v) : fmtRate(v);
  }
  /** Convert a value to a number, or null when it is not usable. */
  function num(v) {
    return v === null || v === undefined || v === "" || isNaN(+v) ? null : +v;
  }
  /** Return the value, or a fallback when it is blank. */
  function safe(v, fallback = "N/A") {
    return v === null || v === undefined || String(v).trim() === ""
      ? fallback
      : v;
  }

  /** Build the star row for a 1–5 rating. */
  function starGlyphHtml(n) {
    const x = parseInt(n, 10);
    if (!(x >= 1 && x <= 5)) return "";
    let h = "";
    for (let i = 1; i <= 5; i++)
      h += `<span class="${i <= x ? "glyph-on" : "glyph-off"}">★</span>`;
    return h;
  }

  /* =========================================================================
   * 4. FETCHING DATA
   * =======================================================================*/

  /**
   * Build a proxied datastore-query URL with optional equality conditions.
   * @param {string} datasetId
   * @param {{property:string,value:string,operator?:string}[]} [conditions]
   * @param {number} [limit]
   * @returns {string} a same-origin /api/cms URL (never blocked by CORS).
   */
  function queryUrl(datasetId, conditions = [], limit = 50) {
    const p = new URLSearchParams();
    conditions.forEach((c, i) => {
      p.append(`conditions[${i}][property]`, c.property);
      p.append(`conditions[${i}][value]`, c.value);
      p.append(`conditions[${i}][operator]`, c.operator || "=");
    });
    p.append("limit", String(limit));
    const endpoint = `${CMS_QUERY_PATH}/${datasetId}/0?${p.toString()}`;
    return `${PROXY}?endpoint=${encodeURIComponent(endpoint)}`;
  }

  /** Fetch JSON and fail loudly if the response is not OK. */
  async function fetchJson(url) {
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`CMS API responded ${res.status}`);
    return res.json();
  }

  /* =========================================================================
   * 5. BUILDING THE REPORT
   * =======================================================================*/

  /**
   * Look up a facility by CCN and build the report object from the three CMS
   * datasets.
   * @param {string} ccn - 6-digit CMS Certification Number.
   * @returns {Promise<object>} the report model.
   * @throws {Error} with `code === "NOT_FOUND"` when no provider row matches.
   */
  async function loadFacility(ccn) {
    // Main provider row. If this is missing, the CCN is not valid.
    const provData = await fetchJson(
      queryUrl(
        DATASET.provider,
        [{ property: "cms_certification_number_ccn", value: ccn }],
        1,
      ),
    );
    const prov = (provData.results || [])[0];
    if (!prov) {
      const err = new Error("NOT_FOUND");
      err.code = "NOT_FOUND";
      throw err;
    }
    const state = prov.state || "";

    // Claims-based measures are optional. The report still works without them.
    let claims = [];
    try {
      const c = await fetchJson(
        queryUrl(
          DATASET.claims,
          [{ property: "cms_certification_number_ccn", value: ccn }],
          50,
        ),
      );
      claims = c.results || [];
    } catch (e) {
      /* metrics best-effort */
    }

    // Put the claim scores into a simple lookup by measure code.
    const facilityScore = {};
    claims.forEach((row) => {
      const code = String(row.measure_code);
      if (MEASURES[code]) facilityScore[code] = row.adjusted_score;
    });

    // Get the national and state benchmark rows.
    async function avgRow(key) {
      try {
        const d = await fetchJson(
          queryUrl(
            DATASET.averages,
            [{ property: "state_or_nation", value: key }],
            1,
          ),
        );
        return (d.results || [])[0] || null;
      } catch (e) {
        return null;
      }
    }
    const [natRow, stateRow] = await Promise.all([
      avgRow("NATION"),
      state ? avgRow(state) : Promise.resolve(null),
    ]);

    return {
      ccn,
      state,
      apiName: titleCase(prov.provider_name),
      legalName: titleCase(prov.legal_business_name),
      location: [
        titleCase(prov.provider_address),
        titleCase(prov.citytown),
        [state, prov.zip_code].filter(Boolean).join(" "),
      ]
        .filter(Boolean)
        .join(", "),
      beds: safe(prov.number_of_certified_beds),
      avgResidents: prov.average_number_of_residents_per_day,
      stars: {
        overall: prov.overall_rating,
        health: prov.health_inspection_rating,
        staffing: prov.staffing_rating,
        qm: prov.qm_rating,
      },
      facilityScore,
      natRow,
      stateRow,
      processingDate:
        prov.processing_date || (claims[0] && claims[0].processing_date) || "",
    };
  }

  /* =========================================================================
   * 6. ROWS AND LINKS
   * =======================================================================*/

  /**
   * Build the 12 hospitalization / ED rows used in the PDF and Word exports.
   * @param {object} model
   * @returns {Array<[string,string]>}
   */
  function buildMetricRows(model) {
    const fs = model.facilityScore,
      nat = model.natRow || {},
      st = model.stateRow || {};
    const m = (code) => MEASURES[code];
    const val = (code) => fmtBy(m(code).kind, fs[code]);
    const natV = (code) => fmtBy(m(code).kind, nat[m(code).avgCol]);
    const stV = (code) => fmtBy(m(code).kind, st[m(code).avgCol]);
    return [
      ["Short Term Hospitalization", val("521")],
      ["STR National Avg. for Hospitalization", natV("521")],
      ["STR State Avg. for Hospitalization", stV("521")],
      ["STR ED Visit", val("522")],
      ["STR ED Visits National Avg.", natV("522")],
      ["STR ED Visits State Avg.", stV("522")],
      ["LT Hospitalization", val("551")],
      ["LT National Avg. for Hospitalization", natV("551")],
      ["LT State Avg. for Hospitalization", stV("551")],
      ["LT ED Visit", val("552")],
      ["LT ED Visits National Avg.", natV("552")],
      ["LT ED Visits State Avg.", stV("552")],
    ];
  }

  /** Show the manual name first, then fall back to the CMS name. */
  function effectiveName(model) {
    const override = $("m_name").value.trim();
    return override || model.apiName || model.legalName || "N/A";
  }

  /** Build the Medicare Care Compare link for this facility. */
  function careCompareUrl(model) {
    const base = `https://www.medicare.gov/care-compare/details/nursing-home/${model.ccn}/view-all`;
    return model.state
      ? `${base}?state=${encodeURIComponent(model.state)}`
      : base;
  }

  /* =========================================================================
   * 7. SHOWING THE REPORT
   * =======================================================================*/

  /** Put the loaded report data into the page. */
  function renderReport(model) {
    $("stateCode").textContent = model.state || "";
    $("stateChip").classList.toggle("hidden", !model.state);

    $("r_name").textContent = effectiveName(model);
    $("r_location").textContent = safe(model.location);
    $("r_beds").textContent = safe(model.beds);

    // Use the CMS average residents/day as a starting point for Current Census.
    if (!$("m_census").value && model.avgResidents)
      $("m_census").value = Math.round(model.avgResidents);

    // Star tiles: number, color, and star icons.
    [
      ["overall", "s_overall", "g_overall"],
      ["health", "s_health", "g_health"],
      ["staffing", "s_staff", "g_staff"],
      ["qm", "s_qm", "g_qm"],
    ].forEach(([key, numId, glyphId]) => {
      const n = model.stars[key];
      const numEl = $(numId),
        gEl = $(glyphId);
      numEl.textContent = n === null || n === undefined || n === "" ? "N/A" : n;
      numEl.dataset.rating =
        n === null || n === undefined || n === ""
          ? ""
          : String(parseInt(n, 10) || "");
      gEl.innerHTML = starGlyphHtml(n);
    });

    renderComparison(model);
    $("careCompareLink").href = careCompareUrl(model);

    $("dataNote").textContent =
      `Live data from CMS Provider Data Catalog (data.cms.gov)${model.processingDate ? " · processing date " + model.processingDate : ""}. ` +
      `Values reflect the current CMS release and may differ from older sample snapshots.`;

    renderCharts(model);
    $("report").classList.remove("hidden");
  }

  /**
   * Render the comparison table for facility, national, and state values.
   * Lower is better for these metrics, so the flag shows that direction.
   */
  function renderComparison(model) {
    const fs = model.facilityScore,
      nat = model.natRow || {},
      st = model.stateRow || {};
    const defs = [
      {
        code: "521",
        label: "Short Term Hospitalization",
        unit: "% of short-stay residents",
      },
      { code: "522", label: "STR ED Visit", unit: "% of short-stay residents" },
      {
        code: "551",
        label: "LT Hospitalization",
        unit: "per 1,000 long-stay days",
      },
      { code: "552", label: "LT ED Visit", unit: "per 1,000 long-stay days" },
    ];
    const tbody = $("metricsBody");
    tbody.innerHTML = "";
    defs.forEach((d) => {
      const kind = MEASURES[d.code].kind,
        col = MEASURES[d.code].avgCol;
      const f = num(fs[d.code]),
        n = num(nat[col]);
      let flag = "",
        mark = "";
      if (f != null && n != null) {
        if (f > n) {
          flag = "worse";
          mark = "▲";
        } else if (f < n) {
          flag = "better";
          mark = "▼";
        }
      }
      const tr = document.createElement("tr");
      tr.className = "data-row";
      tr.innerHTML = `<td class="py-2 pr-3 align-top">
           <div class="text-sm font-medium text-ink">${d.label}</div>
           <div class="text-[11px] text-muted">${d.unit}</div>
         </td>
         <td class="py-2 px-3 text-right font-mono text-sm num-tabular" data-flag="${flag}">${fmtBy(kind, fs[d.code])}<span class="flag-mark">${mark}</span></td>
         <td class="py-2 px-3 text-right font-mono text-sm num-tabular text-muted">${fmtBy(kind, nat[col])}</td>
         <td class="py-2 pl-3 text-right font-mono text-sm num-tabular text-muted">${fmtBy(kind, st[col])}</td>`;
      tbody.appendChild(tr);
    });
  }

  /**
   * Draw the two grouped bar charts. Short-stay and long-stay are split
   * because they use different units. If Chart.js did not load, we just stop.
   */
  function renderCharts(model) {
    if (typeof Chart === "undefined") return;
    const fs = model.facilityScore,
      nat = model.natRow || {},
      st = model.stateRow || {};
    const C = { facility: "#e6007e", national: "#1b2a6b", state: "#8a90a6" };
    const mkData = (codes) => ({
      labels: codes.map((c) => c.label),
      datasets: [
        {
          label: "Facility",
          backgroundColor: C.facility,
          data: codes.map((c) => num(fs[c.code])),
        },
        {
          label: "National Avg",
          backgroundColor: C.national,
          data: codes.map((c) => num(nat[MEASURES[c.code].avgCol])),
        },
        {
          label: (model.state || "State") + " Avg",
          backgroundColor: C.state,
          data: codes.map((c) => num(st[MEASURES[c.code].avgCol])),
        },
      ],
    });
    const opts = (suffix) => ({
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: "bottom",
          labels: { boxWidth: 10, font: { size: 11 }, color: "#6b6f76" },
        },
        tooltip: {
          callbacks: {
            label: (ctx) =>
              `${ctx.dataset.label}: ${ctx.parsed.y == null ? "N/A" : ctx.parsed.y.toFixed(2) + suffix}`,
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          grid: { color: "#eceae4" },
          ticks: { font: { size: 11 }, color: "#6b6f76" },
        },
        x: {
          grid: { display: false },
          ticks: { font: { size: 11 }, color: "#15171c" },
        },
      },
    });
    if (charts.str) charts.str.destroy();
    if (charts.lt) charts.lt.destroy();
    charts.str = new Chart($("chartSTR"), {
      type: "bar",
      data: mkData([
        { code: "521", label: "Short Term Hosp." },
        { code: "522", label: "STR ED Visit" },
      ]),
      options: opts("%"),
    });
    charts.lt = new Chart($("chartLT"), {
      type: "bar",
      data: mkData([
        { code: "551", label: "LT Hosp." },
        { code: "552", label: "LT ED Visit" },
      ]),
      options: opts(""),
    });
  }

  /* =========================================================================
   * 8. EXPORTS
   * =======================================================================*/

  /** Generate a branded PDF version of the current report. */
  function downloadPdf() {
    if (!current) return;
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: "pt", format: "letter" });
    const pageW = doc.internal.pageSize.getWidth();
    const cx = pageW / 2;

    // Use the logo first. If it is missing, fall back to text.
    let topY = 40;
    if (LOGO.dataUrl) {
      const w = 150,
        h = (w * LOGO.h) / LOGO.w;
      doc.addImage(LOGO.dataUrl, "PNG", cx - w / 2, topY, w, h);
      topY += h + 18;
    } else {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(22);
      doc.setTextColor(230, 0, 126);
      doc.text("INFINITE", cx, topY + 14, { align: "center" });
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.setTextColor(110, 116, 128);
      doc.text("Managed by MEDELITE", cx, topY + 28, { align: "center" });
      topY += 44;
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(15);
    doc.setTextColor(21, 23, 28);
    doc.text("FACILITY ASSESSMENT SNAPSHOT", cx, topY, { align: "center" });
    topY += 18;
    doc.setFontSize(13);
    doc.setTextColor(179, 0, 98);
    doc.text(current.state || "", cx, topY, { align: "center" });
    topY += 16;

    const body = [
      ["Name of Facility", effectiveName(current)],
      ["Location", safe(current.location)],
      ["EMR", safe($("m_emr").value)],
      ["Census Capacity", String(safe(current.beds))],
      ["Current Census", safe($("m_census").value)],
      ["Type of Patient", safe($("m_ptype").value)],
      ["Previous Coverage from Medelite", safe($("m_prevcov").value)],
      [
        "Previous Provider Performance from Medelite",
        safe($("m_prevperf").value),
      ],
      ["Medical Coverage", safe($("m_medcov").value)],
      ["Overall Star Rating", String(safe(current.stars.overall))],
      ["Health Inspection", String(safe(current.stars.health))],
      ["Staffing", String(safe(current.stars.staffing))],
      ["Quality of Resident Care", String(safe(current.stars.qm))],
    ].concat(buildMetricRows(current));

    doc.autoTable({
      startY: topY,
      margin: { left: 54, right: 54 },
      body,
      theme: "grid",
      styles: {
        font: "helvetica",
        fontSize: 10,
        cellPadding: 5,
        textColor: [40, 44, 56],
        lineColor: [225, 222, 215],
      },
      columnStyles: {
        0: { fontStyle: "bold", cellWidth: 250 },
        1: { cellWidth: "auto" },
      },
    });

    let y = doc.lastAutoTable.finalY + 22;
    const url = careCompareUrl(current);
    doc.setFontSize(9);
    doc.setTextColor(110, 116, 128);
    doc.text("Official source — CMS Medicare Care Compare:", 54, y);
    y += 13;
    doc.setTextColor(27, 42, 107);
    doc.textWithLink(url, 54, y, { url });
    y += 18;
    doc.setTextColor(150, 154, 165);
    doc.setFontSize(8);
    doc.text(
      "Generated by INFINITE (Managed by Medelite). Public data: CMS Provider Data Catalog, data.cms.gov" +
        (current.processingDate
          ? " — processing date " + current.processingDate + "."
          : "."),
      54,
      y,
      { maxWidth: pageW - 108 },
    );

    const safeName = effectiveName(current)
      .replace(/[^\w]+/g, "_")
      .replace(/^_+|_+$/g, "");
    doc.save(`Facility_Assessment_${current.ccn}_${safeName || "report"}.pdf`);
  }

  /** Build and download an editable Word (.docx) version of the report. */
  async function downloadDocx() {
    if (!current) return;
    if (typeof docx === "undefined") {
      setStatus("Word export library failed to load.", "error");
      return;
    }
    const D = docx;
    const PINK = "E6007E",
      INK = "15171C",
      GREY = "6B6F76";

    const row = (k, v) =>
      new D.TableRow({
        children: [
          new D.TableCell({
            width: { size: 55, type: D.WidthType.PERCENTAGE },
            children: [
              new D.Paragraph({
                children: [
                  new D.TextRun({ text: k, bold: true, color: INK, size: 20 }),
                ],
              }),
            ],
          }),
          new D.TableCell({
            children: [
              new D.Paragraph({
                children: [
                  new D.TextRun({
                    text: String(v == null || v === "" ? "N/A" : v),
                    color: "333333",
                    size: 20,
                  }),
                ],
              }),
            ],
          }),
        ],
      });
    const center = (children) =>
      new D.Paragraph({ alignment: D.AlignmentType.CENTER, children });
    // Same branding idea as the PDF: logo first, text if needed.
    const logoPara = () =>
      LOGO.bytes
        ? new D.Paragraph({
            alignment: D.AlignmentType.CENTER,
            children: [
              new D.ImageRun({
                data: LOGO.bytes,
                transformation: {
                  width: 200,
                  height: Math.round((200 * LOGO.h) / LOGO.w),
                },
              }),
            ],
          })
        : center([
            new D.TextRun({
              text: "INFINITE — Managed by MEDELITE",
              bold: true,
              size: 32,
              color: PINK,
            }),
          ]);

    const bodyRows = [
      ["Name of Facility", effectiveName(current)],
      ["Location", safe(current.location)],
      ["EMR", $("m_emr").value],
      ["Census Capacity", current.beds],
      ["Current Census", $("m_census").value],
      ["Type of Patient", $("m_ptype").value],
      ["Previous Coverage from Medelite", $("m_prevcov").value],
      ["Previous Provider Performance from Medelite", $("m_prevperf").value],
      ["Medical Coverage", $("m_medcov").value],
      ["Overall Star Rating", current.stars.overall],
      ["Health Inspection", current.stars.health],
      ["Staffing", current.stars.staffing],
      ["Quality of Resident Care", current.stars.qm],
    ].concat(buildMetricRows(current));

    const url = careCompareUrl(current);
    const doc = new D.Document({
      sections: [
        {
          children: [
            logoPara(),
            center([
              new D.TextRun({
                text: "FACILITY ASSESSMENT SNAPSHOT",
                bold: true,
                size: 30,
                color: INK,
              }),
            ]),
            center([
              new D.TextRun({
                text: current.state || "",
                bold: true,
                size: 26,
                color: "B30062",
              }),
            ]),
            new D.Paragraph({ text: "" }),
            new D.Table({
              width: { size: 100, type: D.WidthType.PERCENTAGE },
              rows: bodyRows.map(([k, v]) => row(k, v)),
            }),
            new D.Paragraph({ text: "" }),
            new D.Paragraph({
              children: [
                new D.TextRun({
                  text: "Official source — CMS Medicare Care Compare: ",
                  size: 18,
                  color: GREY,
                }),
                new D.ExternalHyperlink({
                  link: url,
                  children: [
                    new D.TextRun({ text: url, style: "Hyperlink", size: 18 }),
                  ],
                }),
              ],
            }),
            new D.Paragraph({
              children: [
                new D.TextRun({
                  text:
                    "Generated by INFINITE (Managed by Medelite). Public data: CMS Provider Data Catalog, data.cms.gov" +
                    (current.processingDate
                      ? " — processing date " + current.processingDate + "."
                      : "."),
                  size: 16,
                  color: "9A9EA5",
                  italics: true,
                }),
              ],
            }),
          ],
        },
      ],
    });

    try {
      const blob = await D.Packer.toBlob(doc);
      const safeName = effectiveName(current)
        .replace(/[^\w]+/g, "_")
        .replace(/^_+|_+$/g, "");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `Facility_Assessment_${current.ccn}_${safeName || "report"}.docx`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(a.href);
        a.remove();
      }, 1000);
    } catch (e) {
      setStatus(
        "Could not generate the Word document (" + e.message + ").",
        "error",
      );
    }
  }

  /* =========================================================================
   * 9. BUTTONS AND EVENTS
   * =======================================================================*/

  /** Check the CCN, load the facility, and show the report or an error. */
  async function handleFetch() {
    const raw = $("ccn").value.trim();
    if (!/^\d{6}$/.test(raw)) {
      setStatus(
        "Enter a valid 6-digit CCN (digits only), e.g. 686123.",
        "error",
      );
      return;
    }
    $("fetchBtn").disabled = true;
    $("fetchBtn").innerHTML =
      '<svg class="h-4 w-4 spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.2-8.6"/></svg><span>Fetching…</span>';
    setStatus("Querying CMS for CCN " + raw + "…", "loading");
    try {
      const model = await loadFacility(raw);
      current = model;
      renderReport(model);
      setStatus(
        "Loaded " + (model.apiName || "facility") + " · " + model.state + ".",
        "ok",
      );
      $("report").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      $("report").classList.add("hidden");
      current = null;
      if (e.code === "NOT_FOUND")
        setStatus(
          "No facility found for CCN " +
            raw +
            ". Check the number, or try 686123.",
          "error",
        );
      else
        setStatus(
          "Could not reach the CMS API (" +
            e.message +
            "). Check your connection and retry.",
          "error",
        );
    } finally {
      $("fetchBtn").disabled = false;
      $("fetchBtn").innerHTML = FETCH_LABEL;
    }
  }

  /** Reset the screen back to the empty state. */
  function resetAll() {
    current = null;
    if (charts.str) {
      charts.str.destroy();
      charts.str = null;
    }
    if (charts.lt) {
      charts.lt.destroy();
      charts.lt = null;
    }
    $("report").classList.add("hidden");
    $("stateChip").classList.add("hidden");
    [
      "m_name",
      "m_emr",
      "m_census",
      "m_ptype",
      "m_prevperf",
      "m_medcov",
    ].forEach((id) => ($(id).value = ""));
    $("m_prevcov").value = "";
    $("ccn").value = "";
    setStatus("", "");
    $("ccn").focus();
  }

  // Save the original button label so we can put it back after loading.
  const FETCH_LABEL = $("fetchBtn").innerHTML;

  $("fetchBtn").addEventListener("click", handleFetch);
  $("ccn").addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleFetch();
  });
  $("sampleBtn").addEventListener("click", () => {
    $("ccn").value = "686123";
    handleFetch();
  });
  $("pdfBtn").addEventListener("click", downloadPdf);
  $("docxBtn").addEventListener("click", downloadDocx);
  $("printBtn").addEventListener("click", () => window.print());
  $("resetBtn").addEventListener("click", resetAll);
  $("m_name").addEventListener("input", () => {
    if (current) $("r_name").textContent = effectiveName(current);
  });
})();
