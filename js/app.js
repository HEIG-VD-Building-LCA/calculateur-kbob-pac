/**
 * js/app.js
 * Contrôleur page unique multilingue (FR / DE / IT / EN).
 * Base fixe : BAFU:2026v1 | Périmètre fixe : KBOB 2027 (Fabrication¹ et élimination).
 * - Aperçu graphique masquable (3 cartes + barre de contribution horizontale légère : UBP'21, NRE, GES fossiles).
 * - Tableau des indicateurs en mode « Liste réduite » (3 indicateurs clés) ou « Liste complète » (KBOB 2027 + EF 3.1).
 */
import { loadAllData } from "./data_loader.js";
import {
  CADRE_SIA_REGLEMENTAIRE,
  PUISSANCE_DEFAUT_KW,
  PUISSANCE_MAX_KW,
  PUISSANCE_MIN_KW,
  SCOPE_SIA_KBOB,
  UNITE_APPAREIL,
  calculerEcobilan,
  formaterValeur,
} from "./kbob_engine.js";
import {
  exportCsv,
  exportExcelKbob2027,
  exportHtml,
  exportPdf,
} from "./exporters.js";
import {
  buildConfiguredTitle,
  detectInitialLang,
  getPack,
  localizeFluidOption,
  localizeIndicator,
  localizeTech,
  localizeUnite,
  normalizeLang,
  saveLang,
  t,
} from "./i18n.js";

// Ordre aligné sur le libellé : UBP'21, énergie primaire non renouvelable, émissions de GES fossiles
const REDUCED_IDS = ["ubp", "nre", "ges"];
const KBOB_MAIN_ORDER = ["ubp", "nre", "re", "ges"];

let copyResetTimer = null;

const state = {
  lang: detectInitialLang(),
  dataset: null,
  reglesMasse: [],
  technologie: "",
  puissanceKw: PUISSANCE_DEFAUT_KW,
  fluideOptionId: "",
  masseConnue: false,
  masseSaisieKg: "",
  masseReference: "",
  uniteReference: UNITE_APPAREIL,
  showOverview: true,
  showFullList: false,
  lastResult: null,
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showWarning(msg) {
  const el = document.getElementById("warning-banner");
  if (!msg) {
    el.textContent = "";
    el.classList.remove("visible");
  } else {
    el.textContent = msg;
    el.classList.add("visible");
  }
}

function computePhaseShares(vals) {
  const fab = Math.max(0, Number(vals?.fabrication) || 0);
  const elim = Math.max(0, Number(vals?.elimination) || 0);
  const sum = fab + elim;
  if (sum <= 0) {
    return { pctFab: 0, pctElim: 0 };
  }
  const pctFab = (fab / sum) * 100;
  const pctElim = Math.max(0, 100 - pctFab);
  return { pctFab, pctElim };
}

function splitIndicators(res) {
  const localized = res.indicators.map((i) => localizeIndicator(i, state.lang));
  const byId = new Map(localized.map((i) => [i.id, i]));

  const principauxRaw = localized.filter((i) => i.groupe === "principal" || i.afficher_par_defaut);
  const principaux = [
    ...KBOB_MAIN_ORDER.map((id) => byId.get(id)).filter(Boolean),
    ...principauxRaw.filter((i) => !KBOB_MAIN_ORDER.includes(i.id)),
  ];

  const principauxSet = new Set(principaux.map((i) => i.id));
  const complementaires = localized.filter((i) => !principauxSet.has(i.id));

  const reduced = REDUCED_IDS.map((id) => byId.get(id)).filter(Boolean);
  return {
    reduced: reduced.length ? reduced : principaux.slice(0, 3),
    principaux,
    complementaires,
  };
}

function applyStaticTranslations() {
  const lang = state.lang;
  const pack = getPack(lang);

  document.documentElement.lang = lang;
  document.title = t(lang, "pageTitle");

  document.querySelectorAll(".lang-btn").forEach((btn) => {
    const isActive = btn.dataset.lang === lang;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-pressed", String(isActive));
  });

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(lang, el.dataset.i18n);
  });

  document.querySelectorAll("[data-i18n-html]").forEach((el) => {
    el.innerHTML = t(lang, el.dataset.i18nHtml);
  });

  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(lang, el.dataset.i18nPlaceholder);
  });

  document.getElementById("unit-lbl-appareil").textContent = localizeUnite("appareil", lang, "short");
  document.getElementById("unit-lbl-kw").textContent = localizeUnite("kw", lang, "short");
  document.getElementById("unit-lbl-kg").textContent = localizeUnite("kg", lang, "short");

  const docMethodo = document.getElementById("doc-methodo-link");
  const docCdc = document.getElementById("doc-cdc-link");
  if (docMethodo && pack.docs?.methodo) docMethodo.setAttribute("href", pack.docs.methodo);
  if (docCdc && pack.docs?.cdc) docCdc.setAttribute("href", pack.docs.cdc);

  clearTimeout(copyResetTimer);
  const copyBtn = document.getElementById("btn-copy-tables");
  if (copyBtn) {
    copyBtn.classList.remove("btn-copied");
    copyBtn.textContent = t(lang, "copyTablesBtn");
  }

  updateTableModeBadge();
}

function setLanguage(newLang) {
  state.lang = normalizeLang(newLang);
  saveLang(state.lang);
  applyStaticTranslations();

  if (state.dataset) {
    renderTechSegmented();
    syncFluidesDropdown();
    recalculateAndRender();
  }
}

function renderTechSegmented() {
  const ds = state.dataset;
  const container = document.getElementById("tech-segmented");
  if (!ds.technologies.includes(state.technologie)) {
    state.technologie = ds.technologies[0];
  }

  container.innerHTML = ds.technologies
    .map((tech) => {
      const checked = tech === state.technologie ? "checked" : "";
      const label = localizeTech(tech, state.lang);
      return `
        <label class="seg-option">
          <input type="radio" name="technologie" value="${escapeHtml(tech)}" ${checked} />
          <span>${escapeHtml(label)}</span>
        </label>`;
    })
    .join("");

  container.querySelectorAll("input[name='technologie']").forEach((radio) => {
    radio.addEventListener("change", (e) => {
      state.technologie = e.target.value;
      syncFluidesDropdown();
      recalculateAndRender();
    });
  });
}

function syncFluidesDropdown() {
  const ds = state.dataset;
  const dispo = new Set(ds.fluidesParTech[state.technologie] || []);
  const opts = ds.refrigerantOptions
    .filter((o) => dispo.has(o.fluide_reference))
    .map((o) => localizeFluidOption(o, state.lang));

  const fluSel = document.getElementById("select-fluide");
  fluSel.innerHTML = opts
    .map((o) => `<option value="${escapeHtml(o.id)}">${escapeHtml(o.label)}</option>`)
    .join("");

  if (!opts.some((o) => o.id === state.fluideOptionId)) {
    state.fluideOptionId = opts[0]?.id || "";
  }
  fluSel.value = state.fluideOptionId;
}

function syncOverviewVisibility() {
  const panel = document.getElementById("overview-panel");
  const body = document.getElementById("overview-body");
  const legend = document.getElementById("overview-legend");

  if (panel) panel.classList.toggle("is-collapsed", !state.showOverview);
  if (body) body.style.display = state.showOverview ? "block" : "none";
  if (legend) legend.style.display = state.showOverview ? "flex" : "none";
}

function updateTableModeBadge() {
  const badge = document.getElementById("table-mode-badge");
  if (!badge) return;
  badge.classList.toggle("is-full", state.showFullList);
  badge.textContent = t(
    state.lang,
    state.showFullList ? "badgeFullList" : "badgeReducedList"
  );
}

function renderInputSummaries(res) {
  const lang = state.lang;
  const m = res.massInfo;
  const massSummaryEl = document.getElementById("mass-summary");

  if (!state.masseConnue) {
    massSummaryEl.style.display = "block";
    massSummaryEl.innerHTML = `${escapeHtml(t(lang, "massUsedPrefix"))} <strong>${m.masseUtiliseeKg.toFixed(1)} kg</strong>`;
  } else {
    massSummaryEl.style.display = "none";
    massSummaryEl.innerHTML = "";
  }

  const massInput = document.getElementById("input-masse");
  if (massInput) {
    massInput.placeholder = `${t(lang, "massExamplePrefix")} ${Math.round(m.masseTheoriqueKg)}`;
  }

  const refSuffix = res.masseReference ? ` · ${res.masseReference}` : "";
  document.getElementById("results-subtitle").textContent =
    buildConfiguredTitle(res, lang, true) + refSuffix;
}

function renderOverviewCards(res) {
  const lang = state.lang;
  const { reduced } = splitIndicators(res);
  const fabLabel = t(lang, "phaseFab");
  const elimLabel = t(lang, "phaseElim");

  document.getElementById("kpi-cards").innerHTML = reduced
    .map((ind) => {
      const v = res.values[ind.id];
      const { pctFab, pctElim } = computePhaseShares(v);
      const pctFabStr = pctFab.toFixed(1);
      const pctElimStr = pctElim.toFixed(1);
      const unitStr = ind.unite + res.suffixeUnite;

      return `
        <div class="kpi-card">
          <div class="kpi-title">${escapeHtml(ind.nom_court)}</div>
          <div class="kpi-value">${formaterValeur(v.total, ind)}</div>
          <div class="kpi-unit">${escapeHtml(unitStr)}</div>

          <div class="contrib-bar-wrap" role="img" aria-label="${escapeHtml(`${fabLabel} ${pctFabStr} %, ${elimLabel} ${pctElimStr} %`)}">
            <div class="contrib-bar">
              <span
                class="contrib-seg contrib-seg-fab"
                style="width: ${pctFab.toFixed(2)}%"
                title="${escapeHtml(`${fabLabel}: ${formaterValeur(v.fabrication, ind)} ${unitStr} (${pctFabStr} %)`)}"
              ></span>
              <span
                class="contrib-seg contrib-seg-elim"
                style="width: ${pctElim.toFixed(2)}%"
                title="${escapeHtml(`${elimLabel}: ${formaterValeur(v.elimination, ind)} ${unitStr} (${pctElimStr} %)`)}"
              ></span>
            </div>
          </div>

          <div class="kpi-split">
            <div class="kpi-split-row">
              <span class="kpi-phase-label"><span class="phase-dot dot-fab"></span>${escapeHtml(fabLabel)}</span>
              <span class="kpi-split-vals">
                <strong>${formaterValeur(v.fabrication, ind)}</strong>
                <span class="kpi-pct">(${pctFabStr} %)</span>
              </span>
            </div>
            <div class="kpi-split-row">
              <span class="kpi-phase-label"><span class="phase-dot dot-elim"></span>${escapeHtml(elimLabel)}</span>
              <span class="kpi-split-vals">
                <strong>${formaterValeur(v.elimination, ind)}</strong>
                <span class="kpi-pct">(${pctElimStr} %)</span>
              </span>
            </div>
          </div>
        </div>`;
    })
    .join("");
}

function renderResultsTable(res) {
  const lang = state.lang;
  const { reduced, principaux, complementaires } = splitIndicators(res);
  const copyBtn = document.getElementById("btn-copy-tables");
  const wrap = document.getElementById("results-table-wrap");

  updateTableModeBadge();
  copyBtn.disabled = false;

  const renderRows = (list) =>
    list
      .map((ind) => {
        const v = res.values[ind.id];
        return `
          <tr>
            <td><strong>${escapeHtml(ind.nom)}</strong></td>
            <td class="unit">${escapeHtml(ind.unite + res.suffixeUnite)}</td>
            <td class="num total-col">${formaterValeur(v.total, ind)}</td>
            <td class="num">${formaterValeur(v.fabrication, ind)}</td>
            <td class="num">${formaterValeur(v.elimination, ind)}</td>
          </tr>`;
      })
      .join("");

  let bodyHtml = "";

  if (!state.showFullList) {
    bodyHtml = renderRows(reduced);
  } else {
    bodyHtml += `<tr class="group-row"><td colspan="5">${escapeHtml(t(lang, "groupKbob"))}</td></tr>`;
    bodyHtml += renderRows(principaux);
    if (complementaires.length) {
      bodyHtml += `<tr class="group-row"><td colspan="5">${escapeHtml(
        t(lang, "groupEf31", { count: complementaires.length })
      )}</td></tr>`;
      bodyHtml += renderRows(complementaires);
    }
  }

  wrap.innerHTML = `
    <table class="kbob-table">
      <thead>
        <tr>
          <th>${escapeHtml(t(lang, "colIndicator"))}</th>
          <th>${escapeHtml(t(lang, "colUnit"))}</th>
          <th class="num">${escapeHtml(t(lang, "colTotal"))}</th>
          <th class="num">${escapeHtml(t(lang, "phaseFab"))}</th>
          <th class="num">${escapeHtml(t(lang, "phaseElim"))}</th>
        </tr>
      </thead>
      <tbody>${bodyHtml}</tbody>
    </table>`;
}

function formatNumberForExcelPaste(val, ind) {
  if (!Number.isFinite(val)) return "";
  if (ind.notation_scientifique) {
    return val.toExponential(3);
  }
  const dec = ind.decimales ?? 2;
  return val.toFixed(dec);
}

async function copyActiveTablesToClipboard() {
  const res = state.lastResult;
  if (!res) return;

  const lang = state.lang;
  const { reduced, principaux, complementaires } = splitIndicators(res);
  const lines = [buildConfiguredTitle(res, lang, true)];
  if (res.masseReference) {
    lines.push(`${t(lang, "metaMassRef")}\t${res.masseReference}`);
  }
  lines.push("");

  const headerRow = [
    t(lang, "colIndicator"),
    t(lang, "colUnit"),
    t(lang, "colTotal"),
    t(lang, "phaseFab"),
    t(lang, "phaseElim"),
  ].join("\t");

  const appendBlock = (title, list, withTitle = false) => {
    if (withTitle) lines.push(title);
    lines.push(headerRow);
    for (const ind of list) {
      const v = res.values[ind.id];
      lines.push(
        [
          ind.nom,
          `${ind.unite}${res.suffixeUnite}`,
          formatNumberForExcelPaste(v.total, ind),
          formatNumberForExcelPaste(v.fabrication, ind),
          formatNumberForExcelPaste(v.elimination, ind),
        ].join("\t")
      );
    }
  };

  if (!state.showFullList) {
    appendBlock(t(lang, "badgeReducedList"), reduced, false);
  } else {
    appendBlock(t(lang, "groupKbob"), principaux, true);
    if (complementaires.length) {
      lines.push("");
      appendBlock(
        t(lang, "groupEf31", { count: complementaires.length }),
        complementaires,
        true
      );
    }
  }

  lines.push("");
  lines.push(t(lang, "footnoteText"));

  const tsv = lines.join("\r\n");

  let copied = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(tsv);
      copied = true;
    }
  } catch {
    copied = false;
  }

  if (!copied) {
    const ta = document.createElement("textarea");
    ta.value = tsv;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    document.body.removeChild(ta);
  }

  const btn = document.getElementById("btn-copy-tables");
  if (copied && btn) {
    clearTimeout(copyResetTimer);
    btn.textContent = t(state.lang, "copiedBtn");
    btn.classList.add("btn-copied");
    copyResetTimer = setTimeout(() => {
      btn.textContent = t(state.lang, "copyTablesBtn");
      btn.classList.remove("btn-copied");
    }, 2200);
  }
}

function recalculateAndRender() {
  const lang = state.lang;
  const warnings = [];
  let pVal = Number(state.puissanceKw);
  if (!Number.isFinite(pVal) || state.puissanceKw === "") {
    pVal = PUISSANCE_DEFAUT_KW;
  }
  if (pVal < PUISSANCE_MIN_KW || pVal > PUISSANCE_MAX_KW) {
    pVal = Math.max(PUISSANCE_MIN_KW, Math.min(PUISSANCE_MAX_KW, pVal));
    state.puissanceKw = pVal;
    document.getElementById("input-puissance").value = pVal;
    document.getElementById("range-puissance").value = pVal;
    warnings.push(t(lang, "warnPowerClamped", { min: PUISSANCE_MIN_KW, max: PUISSANCE_MAX_KW }));
  }

  if (state.masseConnue && state.masseSaisieKg !== "" && Number(state.masseSaisieKg) <= 0) {
    warnings.push(t(lang, "warnMassInvalid"));
  }
  showWarning(warnings.join(" "));

  const res = calculerEcobilan({
    dataset: state.dataset,
    reglesMasse: state.reglesMasse,
    cadreEvaluation: CADRE_SIA_REGLEMENTAIRE,
    technologie: state.technologie,
    puissanceKw: pVal,
    fluideOptionId: state.fluideOptionId,
    masseConnue: state.masseConnue,
    masseSaisieKg: state.masseSaisieKg,
    scope: SCOPE_SIA_KBOB,
    uniteReference: state.uniteReference,
  });

  res.fluideOptionId = state.fluideOptionId;
  res.masseReference = state.masseConnue ? state.masseReference.trim() : "";

  state.lastResult = res;
  renderInputSummaries(res);
  renderOverviewCards(res);
  syncOverviewVisibility();
  renderResultsTable(res);
}

function bindEvents() {
  document.querySelectorAll(".safe-logo").forEach((img) => {
    const hide = () => {
      img.style.display = "none";
    };
    img.addEventListener("error", hide);
    if (img.complete && img.naturalWidth === 0) {
      hide();
    }
  });

  document.querySelectorAll(".lang-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.lang && btn.dataset.lang !== state.lang) {
        setLanguage(btn.dataset.lang);
      }
    });
  });

  const inputP = document.getElementById("input-puissance");
  const rangeP = document.getElementById("range-puissance");

  rangeP.addEventListener("input", (e) => {
    state.puissanceKw = Number(e.target.value);
    inputP.value = state.puissanceKw;
    recalculateAndRender();
  });

  inputP.addEventListener("input", (e) => {
    const val = Number(e.target.value);
    if (Number.isFinite(val) && val >= PUISSANCE_MIN_KW && val <= PUISSANCE_MAX_KW) {
      state.puissanceKw = val;
      rangeP.value = val;
      recalculateAndRender();
    }
  });

  inputP.addEventListener("change", (e) => {
    state.puissanceKw = e.target.value;
    recalculateAndRender();
  });

  document.getElementById("select-fluide").addEventListener("change", (e) => {
    state.fluideOptionId = e.target.value;
    recalculateAndRender();
  });

  document.querySelectorAll("input[name='masse_statut']").forEach((radio) => {
    radio.addEventListener("change", (e) => {
      state.masseConnue = e.target.value === "connue";
      document.getElementById("masse-saisie-wrap").style.display = state.masseConnue ? "block" : "none";
      recalculateAndRender();
    });
  });

  document.getElementById("input-masse").addEventListener("input", (e) => {
    state.masseSaisieKg = e.target.value;
    recalculateAndRender();
  });

  document.getElementById("input-masse-ref").addEventListener("input", (e) => {
    state.masseReference = e.target.value;
    if (state.lastResult) {
      state.lastResult.masseReference = state.masseConnue ? state.masseReference.trim() : "";
      renderInputSummaries(state.lastResult);
    }
  });

  document.querySelectorAll("input[name='unite']").forEach((radio) => {
    radio.addEventListener("change", (e) => {
      state.uniteReference = e.target.value;
      recalculateAndRender();
    });
  });

  document.getElementById("cb-show-overview").addEventListener("change", (e) => {
    state.showOverview = e.target.checked;
    syncOverviewVisibility();
  });

  document.getElementById("cb-full-list").addEventListener("change", (e) => {
    state.showFullList = e.target.checked;
    if (state.lastResult) renderResultsTable(state.lastResult);
  });

  document.getElementById("btn-copy-tables").addEventListener("click", copyActiveTablesToClipboard);

  document.getElementById("btn-export-xlsx").addEventListener("click", () => {
    if (state.lastResult) exportExcelKbob2027(state.lastResult, state.lang);
  });

  document.getElementById("btn-export-csv").addEventListener("click", () => {
    if (state.lastResult) exportCsv(state.lastResult, state.lang);
  });

  document.getElementById("btn-export-html").addEventListener("click", () => {
    if (state.lastResult) {
      exportHtml(state.lastResult, {
        lang: state.lang,
        showOverview: state.showOverview,
        showFullList: state.showFullList,
      });
    }
  });

  document.getElementById("btn-export-pdf").addEventListener("click", () => {
    if (state.lastResult) {
      exportPdf(state.lastResult, {
        lang: state.lang,
        showOverview: state.showOverview,
        showFullList: state.showFullList,
      });
    }
  });
}

async function init() {
  applyStaticTranslations();
  syncOverviewVisibility();
  bindEvents();

  try {
    const { dataset, reglesMasse } = await loadAllData();
    state.dataset = dataset;
    state.reglesMasse = reglesMasse;

    renderTechSegmented();
    syncFluidesDropdown();
    recalculateAndRender();
  } catch (err) {
    console.error(err);
    showWarning(t(state.lang, "errLoadCsv", { msg: err.message }));
  }
}

document.addEventListener("DOMContentLoaded", init);
