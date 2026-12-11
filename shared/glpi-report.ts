import {
  concludedAt,
  glpiNow,
  resolutionDays,
  slaStatus,
  slaSummary,
} from "./demand-sla.js";
import { countBy, demandKinds } from "./demand-kind.js";
export type ReportTicket = {
  id: string | null;
  glpi_id: string;
  glpi_status: string;
  glpi_created?: string;
  glpi_solved?: string;
  glpi_closed?: string;
  glpi_sla_due?: string;
  kind: string;
  category: string;
  type: string;
  owner?: string;
  owner_name?: string;
  completed?: string;
  [key: string]: any;
};
export type ReportRange = { from: string; to: string };
const dates = (r: ReportTicket) => ({
  created: r.glpi_created,
  solved: r.glpi_solved,
  closed: r.glpi_closed,
  slaDue: r.glpi_sla_due,
});
const day = (s?: string) =>
  /^\d{4}-\d{2}-\d{2}/.test(s || "") ? s!.slice(0, 10) : "";
const inPeriod = (s: string | undefined, range: ReportRange) =>
  !!day(s) && day(s) >= range.from && day(s) <= range.to;
const open = (r: ReportTicket) => !["5", "6"].includes(String(r.glpi_status));
const elapsed = (a: string, b: string) => {
  const value =
    (Date.parse(b.replace(" ", "T") + "Z") -
      Date.parse(a.replace(" ", "T") + "Z")) /
    86400000;
  return Number.isFinite(value) && value >= 0
    ? Math.round(value * 10) / 10
    : null;
};
export function previousRange(range: ReportRange): ReportRange {
  const start = Date.parse(range.from + "T12:00:00Z"),
    end = Date.parse(range.to + "T12:00:00Z"),
    length = Math.round((end - start) / 86400000) + 1;
  return {
    from: new Date(start - length * 86400000).toISOString().slice(0, 10),
    to: new Date(start - 86400000).toISOString().slice(0, 10),
  };
}
/** One imported ticket per row; official GLPI event dates, never first-seen/import dates. */
export function glpiReport(
  all: ReportTicket[],
  range: ReportRange,
  now = glpiNow(),
  includeUndated = false,
  group?: "day" | "week" | "month",
) {
  const opened = all.filter((r) => inPeriod(r.glpi_created, range)),
    solved = all.filter((r) => inPeriod(r.glpi_solved, range)),
    closed = all.filter((r) => inPeriod(r.glpi_closed, range));
  const finalized = all.filter((r) => inPeriod(concludedAt(dates(r)), range));
  const activity = all.filter(
    (r) =>
      inPeriod(r.glpi_created, range) ||
      inPeriod(r.glpi_solved, range) ||
      inPeriod(r.glpi_closed, range) ||
      (includeUndated &&
        !day(r.glpi_created) &&
        !day(r.glpi_solved) &&
        !day(r.glpi_closed)),
  );
  const backlog = all.filter(open),
    overdue = backlog.filter(
      (r) =>
        !!r.glpi_sla_due &&
        slaStatus({ created: r.glpi_created, slaDue: r.glpi_sla_due }, now) ===
          "Em aberto com prazo vencido",
    );
  const timed = finalized
    .map((r) => resolutionDays(dates(r)))
    .filter((v): v is number => v !== undefined)
    .sort((a, b) => a - b);
  const average = timed.length
    ? Math.round((timed.reduce((s, n) => s + n, 0) / timed.length) * 10) / 10
    : null;
  const median = timed.length
    ? (timed[Math.floor((timed.length - 1) / 2)] +
        timed[Math.ceil((timed.length - 1) / 2)]) /
      2
    : null;
  const series = new Map<
    string,
    { day: string; opened: number; solved: number; closed: number }
  >();
  const grouping =
    group ||
    ((Date.parse(range.to) - Date.parse(range.from)) / 86400000 > 90
      ? "month"
      : "day");
  for (const [list, field, date] of [
    [opened, "opened", "glpi_created"],
    [solved, "solved", "glpi_solved"],
    [closed, "closed", "glpi_closed"],
  ] as const)
    for (const r of list) {
      const dateKey = day(r[date]);
      const monday = new Date(dateKey + "T12:00:00Z");
      monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
      const key =
        grouping === "week"
          ? monday.toISOString().slice(0, 10)
          : dateKey.slice(0, grouping === "month" ? 7 : 10);
      const bucket = series.get(key) || {
        day: key,
        opened: 0,
        solved: 0,
        closed: 0,
      };
      bucket[field]++;
      series.set(key, bucket);
    }
  const performance = (key: "type" | "kind" | "category") =>
    countBy(
      activity.map((r) => r[key]),
      key === "kind" ? demandKinds : [],
    ).map((group) => {
      const rows = finalized.filter((r) => r[key] === group.name),
        values = rows
          .map((r) => resolutionDays(dates(r)))
          .filter((v): v is number => v !== undefined)
          .sort((a, b) => a - b);
      const withDeadline = rows.filter((r) => !!r.glpi_sla_due),
        onTime = withDeadline.filter(
          (r) => slaStatus(dates(r), now) === "Concluído no prazo",
        ).length;
      return {
        ...group,
        opened: opened.filter((r) => r[key] === group.name).length,
        finalized: rows.length,
        average: values.length
          ? Math.round(
              (values.reduce((s, n) => s + n, 0) / values.length) * 10,
            ) / 10
          : null,
        median: values.length
          ? (values[Math.floor((values.length - 1) / 2)] +
              values[Math.ceil((values.length - 1) / 2)]) /
            2
          : null,
        onTime,
        withDeadline: withDeadline.length,
      };
    });
  return {
    source: "GLPI",
    range,
    asOf: now,
    totals: {
      opened: opened.length,
      solved: solved.length,
      closed: closed.length,
      finalized: finalized.length,
      net: opened.length - finalized.length,
      backlog: backlog.length,
      overdue: overdue.length,
      average,
      median,
      p90: timed.length ? timed[Math.ceil(timed.length * 0.9) - 1] : null,
      timed: timed.length,
      keduCompleted: all.filter((r) => inPeriod(r.completed, range)).length,
    },
    rows: activity,
    series: [...series.values()].sort((a, b) => a.day.localeCompare(b.day)),
    grouping,
    oldestOpen: backlog
      .map((r) => ({
        ...r,
        days: day(r.glpi_created) ? elapsed(r.glpi_created!, now) : null,
        sla: slaStatus(
          { created: r.glpi_created, slaDue: r.glpi_sla_due },
          now,
        ),
      }))
      .filter((r) => r.days !== null)
      .sort((a, b) => b.days! - a.days!)
      .slice(0, 20),
    slowestFinalized: finalized
      .map((r) => ({
        ...r,
        days: resolutionDays(dates(r)) ?? null,
        sla: slaStatus(dates(r), now),
      }))
      .filter((r) => r.days !== null)
      .sort((a, b) => b.days! - a.days!)
      .slice(0, 20),
    byType: performance("type"),
    byKind: performance("kind"),
    byCategory: performance("category"),
    sla: slaSummary(
      activity.map((r) => ({
        ...dates(r),
        ...(open(r) ? { solved: null, closed: null } : {}),
        kind: r.kind,
      })),
      demandKinds,
      now,
    ),
    missingDates: all.filter((r) => !day(r.glpi_created)).length,
    missingConclusionDates: all.filter(
      (r) => !open(r) && !concludedAt(dates(r)),
    ).length,
    filterOptions: {
      types: countBy(all.map((r) => r.type)),
      categories: countBy(all.map((r) => r.category)),
    },
  };
}
