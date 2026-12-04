import { db, one, all, run, id, now, audit, sql, auditAsync } from "./db.js";
import { DemoTicketSource, RealGlpiSource, glpiConfig, configProblems, ticketHash, type TicketSource, type RawTicket } from "./glpi.js";
import { analyzeTicket } from "./glpi-analysis.js";
import {conversationExpectations,conversationText,conversationEntries} from './request-expectations.js';
import { importGlpiSchools, linkPendingOrganizations } from "./glpi-schools.js";
import { organizations } from "./organizations.js";
import { receiveGlpiDemands } from "./glpi-intake.js";
import { scheduleContractProcessing } from "./contract-processing.js";
import {dailySyncTimes,latestDueSlot,scheduleTimezone} from './glpi-schedule.js';
import { createHash } from 'node:crypto';
import {claimSyncLease,releaseSyncLease,sharedSyncStatus,readSyncCycle,saveSyncCycle,type SyncCycle} from './glpi-sync-state.js';
import type { GlpiBatchOptions } from './glpi.js';

export async function ticketSource(refreshPartialApprovals = false, batch?: GlpiBatchOptions, retryIds: string[] = []): Promise<TicketSource> {
  if (process.env.GLPI_MODE !== "real") return new DemoTicketSource();
  const previous = new Map<string, RawTicket>();
  const rows = await sql.all("SELECT external_id,payload FROM glpi_tickets WHERE mode='real'");
  for (const row of rows) {
    try {
      const current: RawTicket = JSON.parse(row.payload);
      if (current.documentsAvailable === false && !current.documents.length && !current.followups.length) {
        const known = await sql.one(`SELECT payload FROM glpi_ticket_versions WHERE external_id=?
          AND (json_array_length(payload, '$.documents') > 0 OR json_array_length(payload, '$.followups') > 0)
          ORDER BY seen DESC, rowid DESC LIMIT 1`, row.external_id);
        if (known) {
          const historical: RawTicket = JSON.parse(known.payload);
          current.documents = historical.documents;
          current.followups = historical.followups;
          current.documentLinks = historical.documentLinks;
          current.messageAuthors = historical.messageAuthors;
        }
      }
      previous.set(row.external_id, current);
    }
    catch { /* Reimport a ticket whose local payload cannot be read. */ }
  }
  return new RealGlpiSource(glpiConfig(), fetch, [...new Set([...retryIds, ...rows.map(t => t.external_id)])], previous, refreshPartialApprovals, batch);
}
export async function glpiStatus() {
  const config = glpiConfig();
  const mode = process.env.GLPI_MODE === "real" ? "real" : "demo";
  return {
    mode,
    url: mode === "real" ? config.url : "",
    groups: config.groupIds.length ? config.groupIds.map(String) : config.groups,
    problems: mode === "real" ? configProblems(config) : [],
    intervalMinutes: scheduleMinutes(),
    dailyTimes: dailySyncTimes(),
    scheduleTimezone,
    readOnly: true,
    ...await sharedSyncStatus(sql),
    progress: await readSyncCycle(sql).then(cycle => cycle ? { processed: cycle.processed, total: cycle.total, pending: cycle.pending.length } : null),
  };
}
async function context() {
  return {
    schools: await organizations(),
    matrices: await sql.all("SELECT id,school_id FROM contract_registry WHERE instrument_kind='Matriz' AND status='Assinado'"),
  };
}
let running = false;
export class GlpiSyncBusyError extends Error {
  status = 409;
  constructor() { super('Já existe uma sincronização em andamento.'); }
}
/** Imports tickets into a staging table. Idempotent by ticket id + content hash.
 * External changes never overwrite local demands, data or approvals: they are recorded as a new
 * immutable version and flagged for human review.
 * A Vercel Function stops at 300 s: reading stops earlier and the tickets read so far are saved as a partial
 * sync; the next scheduled call completes it, reusing the timelines of unchanged tickets. */
export async function syncGlpi(userId: string | null, source?: TicketSource, timeoutMs = process.env.VERCEL ? 230000 : 600000) {
  if (running) throw new GlpiSyncBusyError();
  running = true;
  let lease: string | null = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const summary = { read: 0, created: 0, changed: 0, unchanged: 0, linkedChanged: 0, demandsCreated: 0, schools: { created: 0, matched: 0, skipped: 0, conflicts: 0 } };
  try {
    lease = await claimSyncLease(sql, id(), timeoutMs);
    if (!lease) throw new GlpiSyncBusyError();
    let cycle: SyncCycle | null = null;
    let retryIds: string[] = [];
    let scope = '';
    if (!source && process.env.GLPI_MODE === 'real') {
      const {url,groups,groupIds,actorTypes,maxTickets,includePending,maxPending,includeOpen,maxOpen} = glpiConfig();
      scope = createHash('sha256').update(JSON.stringify({url,groups,groupIds,actorTypes,maxTickets,includePending,maxPending,includeOpen,maxOpen})).digest('hex');
      cycle = await readSyncCycle(sql);
      if (cycle?.scope !== scope) cycle = null;
      if (cycle && !cycle.pending.length) {
        // A failed, never-imported ticket may have left the recent-ticket quota.
        // Keep it in the next discovery rather than dropping it with the cursor.
        retryIds = cycle.failures;
        cycle = null;
      }
    }
    // Manual calls also continue the pending work, while immediately retrying partial approval rights.
    source ??= await ticketSource(userId !== null, scope ? { pending: cycle?.pending, limit: 100 } : undefined, retryIds);
    let tickets: RawTicket[];
    try {
      tickets = await source.read(controller.signal);
    } catch (error: any) {
      const message = controller.signal.aborted ? "Tempo limite da sincronização excedido." : error.message;
      await sql.run("INSERT INTO sync_logs VALUES(?,?,?,?,?)", id(), "Falha", 0, `${source.mode === "real" ? "GLPI" : "Demonstração"}: ${message}`.slice(0, 500), now());
      await auditAsync(null, userId, "Falha na sincronização GLPI (" + source.mode + ")");
      throw Error(message);
    }
    summary.read = tickets.length;
    const returned = new Set(tickets.map(ticket => ticket.externalId));
    const failures = [...new Set(source.failures)].filter(ticketId => !returned.has(ticketId));
    const reused = source.reused ?? 0;
    const diagnostics = source.failureDetails ?? [];
    const batch = source.batch;
    const allFailures = [...new Set([...(cycle?.failures ?? []), ...failures])];
    const incomplete = [...new Set([...(cycle?.incomplete ?? []), ...tickets.filter(t => !t.documentsAvailable).map(t => t.externalId)])];
    const pending = batch?.remaining ?? [];
    const processed = (cycle?.processed ?? 0) + (batch?.attempted ?? tickets.length + failures.length);
    const total = cycle?.total ?? batch?.total ?? processed;
    const nextCycle: SyncCycle | null = scope && (pending.length || allFailures.length || incomplete.length) ? {
      scope, pending, failures: allFailures, incomplete, processed, total, startedAt: cycle?.startedAt ?? now(),
    } : null;
    const mode = source.mode;
    const ctx = await context();
    await sql.transaction(async () => {
      // Lock the lease row while saving. A stale invocation may never commit over
      // the work list already owned by a newer invocation after expiration.
      if (!(await sql.run('UPDATE settings SET value=value WHERE key=? AND value=?', 'glpiSyncLease:v1', lease)).changes)
        throw Error('A sincronização perdeu sua reserva; o lote não foi salvo. Tente novamente.');
      for (const ticket of tickets) {
        const hash = ticketHash(ticket);
        const payload = JSON.stringify(ticket);
        const analysis = JSON.stringify(analyzeTicket(ticket, ctx));
        const existing = await sql.one("SELECT * FROM glpi_tickets WHERE external_id=?", ticket.externalId);
        const stamp = now();
        if (!existing) {
          await sql.run("INSERT INTO glpi_tickets VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", ticket.externalId, mode, ticket.title.slice(0, 300), ticket.status, hash, payload, analysis, "novo", null, stamp, stamp, null);
          await sql.run("INSERT INTO glpi_ticket_versions VALUES(?,?,?,?,?)", id(), ticket.externalId, hash, payload, stamp);
          summary.created++;
        } else if (existing.hash === hash || existing.hash === ticketHash({...ticket, documentsAvailable: !ticket.documentsAvailable})) {
          // Coverage corrections alone are not a new document version and must not reset the reading queue.
          await sql.run("UPDATE glpi_tickets SET payload=?,analysis=?,last_seen=? WHERE external_id=?", payload, analysis, stamp, ticket.externalId);
          summary.unchanged++;
        } else {
          const state = existing.demand_id ? "alterado após vínculo" : "alterado";
          await sql.run("UPDATE glpi_tickets SET hash=?,payload=?,analysis=?,state=?,title=?,status=?,last_seen=?,changed_at=? WHERE external_id=?", hash, payload, analysis, state, ticket.title.slice(0, 300), ticket.status, stamp, stamp, ticket.externalId);
          await sql.run("INSERT OR IGNORE INTO glpi_ticket_versions VALUES(?,?,?,?,?)", id(), ticket.externalId, hash, payload, stamp);
          summary.changed++;
          if (existing.demand_id) {
            summary.linkedChanged++;
            await auditAsync(existing.demand_id, userId, `Chamado GLPI #${ticket.externalId} mudou após a importação; dados locais preservados — revise as alterações`);
          }
        }
      }
      if (mode === "real") summary.schools = await importGlpiSchools(userId, false);
      if (mode === "real") summary.demandsCreated = (await receiveGlpiDemands(userId, false)).created;
      const organizationsLinked = mode === "real" ? await linkPendingOrganizations(userId) : 0;
      // The work list moves only in the same transaction that saves the imported tickets.
      if (scope && batch) await saveSyncCycle(sql, nextCycle);
      await sql.run("INSERT INTO sync_logs VALUES(?,?,?,?,?)", id(), allFailures.length || pending.length || incomplete.length ? "Parcial" : "Concluído", summary.created, `${mode === "real" ? "GLPI (somente leitura)" : "Demonstração"}: ${summary.read} lidos, ${summary.created} novos, ${summary.changed} alterados (${summary.linkedChanged} já vinculados), ${summary.unchanged} sem alteração. Escolas: ${summary.schools.created} novas, ${summary.schools.conflicts} divergências de nome, ${summary.schools.skipped} chamados sem cadastro automático, ${organizationsLinked} demandas vinculadas à organização. Cadastros existentes preservados.` +
          (mode === "real" ? ` Linhas do tempo reaproveitadas: ${reused}. Aprovações com cobertura parcial: ${tickets.filter(t => t.approvalCoverage === "partial").length}.` : "") +
          (batch ? ` Ciclo: ${processed}/${total} consultados; ${pending.length} aguardam o próximo lote.` : '') +
          (incomplete.length ? ` Consulta de documentos incompleta em ${incomplete.length} chamado(s) no ciclo; cobertura e cópias anteriores preservadas.` : '') +
          (allFailures.length ? ` Chamados não atualizados no ciclo: ${allFailures.length} (${allFailures.slice(0, 12).join(", ")}${allFailures.length > 12 ? ", …" : ""}); serão tentados no próximo ciclo.` : "") +
          (diagnostics.length ? ` Falhas de consulta: ${diagnostics.slice(0, 12).map(f => `${f.path}: ${f.reason}${f.status ? ` (HTTP ${f.status})` : ''}`).join('; ')}.` : ''), now());
    });
    await auditAsync(null, userId, `Sincronização GLPI ${source.mode}: ${summary.created} novos, ${summary.changed} alterados`);
    if(source.mode==="real")await scheduleContractProcessing();
    return { ...summary, reused, failedTickets: failures, pendingTickets: pending.length, incompleteTickets: incomplete.length, cycleComplete: !pending.length && !allFailures.length && !incomplete.length, failureDetails: diagnostics };
  } finally {
    clearTimeout(timer);
    try { if (lease) await releaseSyncLease(sql, lease); }
    finally { running = false; }
  }
}
export function scheduleMinutes() {
  const n = Number(process.env.GLPI_SYNC_INTERVAL_MINUTES || 0);
  return Number.isInteger(n) && n >= 5 && n <= 1440 ? n : 0;
}
/** True when a daily slot has passed without a successful sync since and this caller won its lease.
 * The lease prevents simultaneous dispatch and permits retry after failure or restart. */
async function claimDueSlot(times: string[]) {
  const slot = latestDueSlot(new Date(), times);
  if (!slot || running || (await sharedSyncStatus(sql)).running) return false;
  const due=new Date(slot+'-03:00').toISOString();
  const success=await sql.one("SELECT created FROM sync_logs WHERE status='Concluído' ORDER BY created DESC LIMIT 1");
  // A manual run can start a new cycle after today's slot was completed.
  // Pending work must still be continued by the scheduler.
  const cycle = await readSyncCycle(sql);
  if(success?.created>=due && !cycle?.pending.length && !cycle?.failures.length && !cycle?.incomplete?.length)return false;
  const key='glpiSyncSlot:'+slot,stamp=now();
  const claim=await sql.run("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value<?", key, stamp, new Date(Date.now()-10*60000).toISOString());
  return claim.changes > 0;
}
/** Scheduled sync without a long-running process (Vercel Cron): runs and waits only when a slot is due. */
export async function runDueSync() {
  const times = dailySyncTimes();
  // The reason tells the scheduler log why nothing ran, without exposing configuration values.
  if (!times.length) return { synced: false, reason: "no_times" };
  if (running || (await sharedSyncStatus(sql)).running) return { synced: false, reason: "running" };
  if (!await claimDueSlot(times)) return { synced: false, reason: "not_due" };
  try { return { synced: true, summary: await syncGlpi(null) }; }
  catch (error) {
    // Another instance may win between checking the status and claiming the lease.
    if (error instanceof GlpiSyncBusyError) return { synced: false, reason: 'running' };
    throw error;
  }
}
/** Daily slots in Brasilia time take precedence over the optional interval.
 * Changes to GLPI_SYNC_TIMES are loaded when the backend restarts. */
export async function startSchedule() {
  const times = dailySyncTimes();
  if (times.length && process.env.NODE_ENV !== 'test') {
    const tick = async () => {
      if (await claimDueSlot(times)) void syncGlpi(null).catch(() => { /* Failure remains visible; retry after ten minutes. */ });
    };
    const timer = setInterval(() => { tick().catch(error => console.error("Agendamento GLPI falhou:", error)); }, 15000);
    timer.unref();
    await tick();
    return timer;
  }
  const minutes = scheduleMinutes();
  if (!minutes || process.env.NODE_ENV === "test") return null;
  const timer = setInterval(() => {
    syncGlpi(null).catch(() => {
      /* Failure is recorded in sync_logs. */
    });
  }, minutes * 60000);
  timer.unref();
  return timer;
}
export async function listTickets() {
  const ctx = await context();
  const versions = new Map((await sql.all("SELECT external_id,COUNT(*) n FROM glpi_ticket_versions GROUP BY external_id")).map(r => [r.external_id, r.n]));
  return (await sql.all("SELECT external_id,mode,title,status,state,demand_id,first_seen,last_seen,changed_at,analysis,payload FROM glpi_tickets ORDER BY first_seen DESC,external_id DESC")).map((t) => {
    const payload = JSON.parse(t.payload);
    const analysis=analyzeTicket(payload,ctx);
    return {
      ...t,
      payload: undefined,
      priority: payload.priority || "",
      // Re-analysed with the current registry (schools/matrices may have been registered since).
      analysis,
      reference:conversationExpectations(payload,analysis.fields),
      requestText:conversationText(payload),
      conversation:conversationEntries(payload),
      documents: payload.documents,
      documentsAvailable: payload.documentsAvailable,
      approvalCoverage: payload.approvalCoverage,
      followups: payload.followups.length,
      category: payload.category,
      groups: payload.groups,
      versions: versions.get(t.external_id) ?? 0,
    };
  });
}
