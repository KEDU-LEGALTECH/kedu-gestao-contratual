import { test } from "node:test";
import assert from "node:assert/strict";
import {
  glpiReport,
  previousRange,
  type ReportTicket,
} from "../shared/glpi-report.js";
const row = (
  id: string,
  created: string,
  solved = "",
  closed = "",
  status = "2",
): ReportTicket => ({
  id,
  glpi_id: id,
  glpi_status: status,
  glpi_created: created,
  glpi_solved: solved,
  glpi_closed: closed,
  kind: "Outros",
  category: "Jurídico",
  type: "Parcelamento",
  glpi_sla_due: "2026-12-05 18:00:00",
});
test("GLPI conta cada evento pela data oficial, inclusive solução de chamados antigos, sem duplicar finalizados", () => {
  const rows = [
    row(
      "old",
      "2026-11-01 12:00:00",
      "2026-12-02 12:00:00",
      "2026-12-03 12:00:00",
      "6",
    ),
    row("new", "2026-12-01 12:00:00"),
    row("before", "2026-11-20 12:00:00", "2026-11-30 12:00:00", "", "5"),
  ];
  const report = glpiReport(
    rows,
    { from: "2026-12-01", to: "2026-12-11" },
    "2026-12-11 12:00:00",
  );
  assert.equal(report.totals.opened, 1);
  assert.equal(report.totals.solved, 1);
  assert.equal(report.totals.closed, 1);
  assert.equal(report.totals.finalized, 1);
  assert.equal(report.totals.overdue, 1);
  assert.equal(report.totals.average, 31);
  assert.equal(report.byType[0].withDeadline, 1);
  assert.equal(report.byType[0].onTime, 1);
  assert.equal(report.totals.backlog, 1);
  assert.equal(report.oldestOpen[0].glpi_id, "new");
  assert.equal(report.slowestFinalized[0].glpi_id, "old");
  assert.equal(report.byType[0].name, "Parcelamento");
  assert.deepEqual(previousRange(report.range), {
    from: "2026-11-20",
    to: "2026-11-30",
  });
});
test("datas ausentes não viram datas de importação e valores sem amostra não viram zero", () => {
  const r = row("unknown", "", "", "", "6");
  r.created = "2026-12-04T12:00:00Z";
  const report = glpiReport([r], { from: "2026-12-01", to: "2026-12-11" });
  assert.equal(report.rows.length, 0);
  assert.equal(report.totals.average, null);
  assert.equal(report.missingDates, 1);
  assert.equal(report.missingConclusionDates, 1);
});

test("agrupamento semanal preserva contagens e usa a segunda-feira como início", () => {
  const report = glpiReport(
    [row("a", "2026-12-01 12:00:00", "2026-12-02 12:00:00", "", "5")],
    { from: "2026-12-01", to: "2026-12-11" },
    "2026-12-11 12:00:00",
    false,
    "week",
  );
  assert.equal(report.grouping, "week");
  assert.deepEqual(report.series, [
    { day: "2026-11-30", opened: 1, solved: 1, closed: 0 },
  ]);
});
