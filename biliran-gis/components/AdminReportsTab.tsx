// components/AdminReportsTab.tsx
//
// The admin shell's "Reports" tab (components/AdminShell.tsx) — replaces
// the old AdminComingSoonTab placeholder. Shows every real, logged
// island-wide simulation run that an admin explicitly saved
// (SimulationModePanel.tsx's own "Save to Reports" button, NOT every
// "Start simulation"/tap-to-simulate run — see that component's own
// header comment for why) as a reviewable scenario card: the exact
// rain/duration/weighting-scheme inputs that were run, plus the real,
// already-computed Predicted Alert Count breakdown from that run — never
// recomputed here, just the same numbers SimulationModePanel itself
// showed at the time.
//
// Filters to actionType === 'simulation_run' client-side rather than a
// separate table/endpoint — see supabase/activity-logs-setup.sql's own
// header comment for why Reports and Activity Logs (AdminActivityLogTab.tsx)
// are deliberately two views over one shared log, not two features.
//
// Tapping "Load into Simulation Mode" calls onLoadIntoSimulation (passed
// down from AdminShell.tsx) with exactly this row's saved scenario —
// AdminShell switches to the Rainfall & Scenarios tab and feeds it into
// SimulationModePanel's own `prefillTrigger` prop, which fills the form
// WITHOUT auto-running it (the admin reviews/tweaks, then starts it
// themselves) — a direct, explicit choice, not the same thing
// externalTrigger's tap-to-simulate already does.
//
// "Download PDF" (per card, not a whole-list export) opens a separate,
// print-only page for that one report and calls the browser's own
// print() on it — see downloadReportPdf() below. No new dependency: the
// admin's print dialog is the PDF generator, via its "Save as PDF"
// destination. Besides the same rain/duration/weighting/alert-count
// summary the on-screen card shows, the PDF also lists which barangay per
// municipality landed at each risk level, and its own FSI score
// (breakdownSectionsHtml(), from `details.barangayBreakdown` — see that
// field's own comment in lib/activityLog.ts for why it's optional).

'use client'

import { useEffect, useState } from 'react'
import { loadActivityLogs, type ActivityLogEntry, type BarangayRiskEntry, type SimulationRunDetails } from '@/lib/activityLog'
import { urgencyTierColor, type FsiLabel } from '@/lib/dashboardData'
import { WEIGHT_SCHEME_LABEL } from '@/lib/fsiFactorData'

const ALERT_LABELS: FsiLabel[] = ['Very Low', 'Low', 'Moderate', 'High', 'Very High']

export interface SimulationPrefill {
  minRate: number
  maxRate: number
  durationHours: number
  scheme: SimulationRunDetails['scheme']
  scenarioName: string
}

// Narrows ActivityLogEntry's discriminated union down to the
// 'simulation_run' member — `.filter()` alone checks actionType at
// runtime but doesn't narrow the array's own TS element type, so entry.details
// would still type as the full union (SimulationRunDetails |
// InvitationCreatedDetails) everywhere below without this.
type SimulationRunEntry = Extract<ActivityLogEntry, { actionType: 'simulation_run' }>
function isSimulationRun(e: ActivityLogEntry): e is SimulationRunEntry {
  return e.actionType === 'simulation_run'
}

// Same escaping convention as lib/email.ts's own escapeHtml — these
// strings (scenarioName, actorLabel) are admin-typed, not attacker
// input, but this is a new-window document.write() just like that
// email's HTML body, so the same care applies.
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

// Most-severe-first — a risk report leads with what needs attention, not
// the on-screen summary grid's ascending ALERT_LABELS order.
const BREAKDOWN_ORDER: FsiLabel[] = ['Very High', 'High', 'Moderate', 'Low', 'Very Low']

// Groups one run's per-barangay results into "<label> (<count>)" sections,
// each listing every municipality that has a barangay at that level with
// its own barangay names and FSI scores — the answer to "which barangay
// per municipality is at this level of risk, and what's its FSI," not
// just the aggregate count the on-screen card already shows. `breakdown`
// is undefined for a report saved before this field existed (see
// SimulationRunDetails' own comment) — rendered as a plain note instead
// of silently showing nothing.
function breakdownSectionsHtml(breakdown: BarangayRiskEntry[] | undefined): string {
  if (!breakdown || breakdown.length === 0) {
    return `<p style="font-size:12px;color:#888;margin-top:8px;">Per-barangay breakdown not available for this saved report.</p>`
  }

  let html = ''
  for (const label of BREAKDOWN_ORDER) {
    const entries = breakdown.filter((b) => b.label === label)
    if (entries.length === 0) continue

    const byMuni = new Map<string, BarangayRiskEntry[]>()
    for (const e of entries) {
      const list = byMuni.get(e.municipality) ?? []
      list.push(e)
      byMuni.set(e.municipality, list)
    }

    html += `<h2 style="font-size:14px;margin:18px 0 6px 0;color:${urgencyTierColor(label)};">${escapeHtml(label)} (${entries.length})</h2>`
    for (const muni of [...byMuni.keys()].sort()) {
      // Highest FSI first within each municipality — same "most severe
      // first" ordering this report already uses for its sections.
      const parts = byMuni
        .get(muni)!
        .sort((a, b) => b.fsi - a.fsi)
        .map((e) => `${escapeHtml(e.name)} (${e.fsi.toFixed(2)})`)
        .join(', ')
      html += `<div style="font-size:12px;line-height:1.5;margin-bottom:4px;"><b>${escapeHtml(muni)}:</b> ${parts}</div>`
    }
  }
  return html
}

// "Download PDF" opens a clean, single-report printable page in a new tab
// and triggers the browser's own print dialog there — the admin picks
// "Save as PDF" as the destination. No new dependency, and no change to
// the on-screen card list (which still has its own buttons/layout that
// shouldn't end up in the PDF). Scoped to exactly one report at a time,
// not the full list — matches the per-card placement of this button.
function downloadReportPdf(entry: SimulationRunEntry) {
  const d = entry.details
  // No 'noopener'/'noreferrer' here — this isn't navigating to an
  // external URL (nothing to protect the opener from), and 'noopener'
  // specifically makes window.open() return null, which would silently
  // break the document.write() below on every call (confirmed directly:
  // window.open('', '_blank', 'noopener,noreferrer') returns null in
  // Chromium even for a same-origin blank window).
  const w = window.open('', '_blank')
  if (!w) return // popup blocked — nothing else this can fall back to

  const title = d.scenarioName || 'Untitled scenario'
  const rows = ALERT_LABELS.map(
    (label) =>
      `<tr><td>${escapeHtml(label)}</td><td style="text-align:right;color:${urgencyTierColor(label)};font-weight:700;">${d.alertCounts[label] ?? 0}</td></tr>`
  ).join('')

  w.document.write(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)} — Simulation Report</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; color: #111; padding: 48px; }
  h1 { font-size: 20px; margin: 0 0 4px 0; }
  .meta { color: #555; font-size: 13px; margin-bottom: 24px; }
  .row { display: flex; gap: 32px; margin-bottom: 20px; font-size: 13px; }
  .row b { color: #111; }
  table { border-collapse: collapse; width: 100%; max-width: 360px; }
  td { padding: 6px 10px; border-bottom: 1px solid #ddd; font-size: 13px; }
  .section-heading { font-size: 14px; margin: 28px 0 10px 0; border-top: 1px solid #ddd; padding-top: 16px; }
  .foot { margin-top: 32px; font-size: 11px; color: #888; }
</style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <div class="meta">${escapeHtml(new Date(entry.createdAt).toLocaleString())}${entry.actorLabel ? ' &middot; ' + escapeHtml(entry.actorLabel) : ''}</div>
  <div class="row">
    <div>Rain: <b>${d.minRate}&ndash;${d.maxRate} mm/hr</b></div>
    <div>Duration: <b>${d.durationHours}h</b></div>
    <div>Weighting: <b>${escapeHtml(WEIGHT_SCHEME_LABEL[d.scheme])}</b></div>
  </div>
  <table><tbody>${rows}</tbody></table>
  <h2 class="section-heading">Barangay risk breakdown, by municipality</h2>
  ${breakdownSectionsHtml(d.barangayBreakdown)}
  <div class="foot">Biliran Flood Risk Monitor &mdash; Simulation Report, generated ${escapeHtml(new Date().toLocaleString())}</div>
  <script>
    window.onload = function () { window.print(); };
    window.onafterprint = function () { window.close(); };
  </script>
</body>
</html>`)
  w.document.close()
}

export default function AdminReportsTab({ onLoadIntoSimulation }: { onLoadIntoSimulation: (prefill: SimulationPrefill) => void }) {
  const [logs, setLogs] = useState<SimulationRunEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    loadActivityLogs()
      .then((entries) => {
        if (!cancelled) setLogs(entries.filter(isSimulationRun))
      })
      .catch(() => {
        if (!cancelled) setError('Could not load saved reports.')
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (error) {
    return <p className="text-sm" style={{ color: '#C0392B' }}>{error}</p>
  }

  if (!logs) {
    return <p className="text-sm" style={{ color: 'var(--text-soft)' }}>Loading reports…</p>
  }

  if (logs.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-lg border py-16 text-center" style={{ borderColor: 'var(--card-border)' }}>
        <h3 className="text-base font-semibold" style={{ color: 'var(--text-strong)' }}>
          No reports yet
        </h3>
        <p className="max-w-sm text-sm" style={{ color: 'var(--text-soft)' }}>
          Every island-wide scenario run from the Rainfall & Scenarios tab is saved here automatically. Run one to see it show up.
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {logs.map((entry) => {
        const d = entry.details
        return (
          <div key={entry.id} className="rounded-lg border p-4" style={{ borderColor: 'var(--card-border)' }}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold" style={{ color: 'var(--text-strong)' }}>
                  {d.scenarioName || 'Untitled scenario'}
                </h3>
                <p className="text-xs" style={{ color: 'var(--text-soft)' }}>
                  {new Date(entry.createdAt).toLocaleString()}
                  {entry.actorLabel ? ` · ${entry.actorLabel}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  className="rounded-full border px-3 py-1.5 text-xs font-semibold"
                  style={{ borderColor: 'var(--card-border)', color: 'var(--text-strong)' }}
                  onClick={() => downloadReportPdf(entry)}
                >
                  Download PDF
                </button>
                <button
                  type="button"
                  className="bfw-btn rounded-full px-3 py-1.5 text-xs font-semibold"
                  onClick={() =>
                    onLoadIntoSimulation({
                      minRate: d.minRate,
                      maxRate: d.maxRate,
                      durationHours: d.durationHours,
                      scheme: d.scheme,
                      scenarioName: d.scenarioName,
                    })
                  }
                >
                  Load into Simulation Mode
                </button>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-xs" style={{ color: 'var(--text-soft)' }}>
              <span>
                Rain: <span style={{ color: 'var(--text-strong)' }}>{d.minRate}–{d.maxRate} mm/hr</span>
              </span>
              <span>
                Duration: <span style={{ color: 'var(--text-strong)' }}>{d.durationHours}h</span>
              </span>
              <span>
                Weighting: <span style={{ color: 'var(--text-strong)' }}>{WEIGHT_SCHEME_LABEL[d.scheme]}</span>
              </span>
            </div>

            <div className="mt-3 grid grid-cols-5 gap-2 text-center">
              {ALERT_LABELS.map((label) => (
                <div key={label}>
                  <div className="text-base font-semibold" style={{ color: urgencyTierColor(label) }}>
                    {d.alertCounts[label] ?? 0}
                  </div>
                  <div className="text-[10px]" style={{ color: 'var(--text-soft)' }}>
                    {label}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
