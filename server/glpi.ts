/** Read-only GLPI 10 REST client (apirest.php), following the official GLPI 10.0 apirest.md:
 * initSession with App-Token + "Authorization: user_token", Session-Token on every call,
 * killSession at the end, "range" pagination with Content-Range, sub-items via
 * /:itemtype/:id/:sub_itemtype. Only GET is ever issued; no endpoint of plugins is assumed. */
import { createHash } from "node:crypto";

export type GlpiConfig = {
  url: string;
  appToken: string;
  userToken: string;
  groups: string[];
  groupIds: number[];
  actorTypes: number[];
  timeoutMs: number;
  maxTickets: number;
  pageSize: number;
  retries: number;
  includePending?: boolean;
  maxPending?: number;
  includeOpen?: boolean;
  maxOpen?: number;
};
export type RawTicket = {
  externalId: string;
  title: string;
  status: string;
  priority?: string;
  created: string;
  updated: string;
  category: string;
  groups: string[];
  content: string;
  followups: { id: string; date: string; content: string; private: boolean }[];
  documents: { id: string; name: string; mime: string; sha1: string }[];
  documentLinks?: Record<string, string[]>;
  messageAuthors?: Record<string, string>;
  documentsAvailable: boolean;
  approvalCoverage?: "not_required" | "complete" | "partial";
  timelineCoverage?: "complete" | "partial";
  /** GLPI solution and closing dates, and the SLA deadline for the solution (time_to_resolve), as GLPI writes them. */
  solved?: string;
  closed?: string;
  slaDue?: string;
  slaName?: string;
  /** When approvals last came back partial; the ticket is read again only a day later. */
  approvalsRetried?: string;
};
const glpiDate = (value: unknown) => (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(String(value ?? "")) ? String(value) : "");
/** Dates are outside ticketHash: a new SLA deadline or solution date never marks the ticket as changed. */
export function ticketDeadlines(t: any): Pick<RawTicket, "solved" | "closed" | "slaDue" | "slaName"> {
  const slaName = String(t?.slas_id_ttr ?? "");
  return { solved: glpiDate(t?.solvedate), closed: glpiDate(t?.closedate), slaDue: glpiDate(t?.time_to_resolve), slaName: /^\d*$/.test(slaName) ? "" : slaName };
}
function preserveTimeline(current: RawTicket, previous: RawTicket, approvalsOnly: boolean) {
  const approval = (id: string) => id.startsWith("TicketValidation:");
  const messages = new Map(previous.followups.filter(entry => !approvalsOnly || approval(entry.id)).map(entry => [entry.id, entry]));
  for (const entry of current.followups) messages.set(entry.id, entry);
  const links = { ...current.documentLinks };
  const documents = new Map(current.documents.map(doc => [doc.id, doc]));
  const authors = { ...current.messageAuthors };
  const retained = new Set<string>();
  const nowPrivate = new Set<string>();
  for (const [entry, ids] of Object.entries(previous.documentLinks ?? {})) {
    if (approvalsOnly && !approval(entry)) continue;
    if (messages.get(entry)?.private) {
      ids.forEach(id => nowPrivate.add(id));
      continue;
    }
    links[entry] = [...new Set([...(links[entry] ?? []), ...ids])];
    ids.forEach(id => retained.add(id));
  }
  for (const doc of previous.documents) {
    if (nowPrivate.has(doc.id) && !retained.has(doc.id)) continue;
    if ((!approvalsOnly || retained.has(doc.id)) && (!documents.has(doc.id) || (!documents.get(doc.id)?.mime && !documents.get(doc.id)?.sha1)))
      documents.set(doc.id, doc);
  }
  for (const [entry, author] of Object.entries(previous.messageAuthors ?? {}))
    if ((!approvalsOnly || approval(entry)) && !authors[entry]) authors[entry] = author;
  return { ...current, documents: [...documents.values()], documentLinks: links, messageAuthors: authors,
    followups: [...messages.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)) };
}
export interface TicketSource {
  mode: "demo" | "real";
  read(signal: AbortSignal): Promise<RawTicket[]>;
  failures?: string[];
  reused?: number;
  failureDetails?: GlpiFailure[];
  batch?: { remaining: string[]; total: number; attempted: number };
}

export type GlpiFailure = { ticketId: string; path: string; reason: string; status?: number };
export type GlpiBatchOptions = { pending?: string[]; limit: number };
/** Diagnostic labels contain neither response bodies, document text nor credentials. */
export function glpiFailure(ticketId: string, path: string, error: unknown, signal?: AbortSignal): GlpiFailure {
  const status = error instanceof GlpiError ? error.status : undefined;
  const message = error instanceof Error ? error.message : '';
  const reason = signal?.aborted ? 'limite_da_execucao' : status === 403 ? 'permissao_negada' :
    status === 401 ? 'autenticacao' : /timeout|tempo limite|TimeoutError/i.test(message) ? 'tempo_limite' :
    /ENOTFOUND|EAI_AGAIN/.test(message) ? 'dns' : /fetch failed|ENETUNREACH|ECONN|UND_ERR/.test(message) ? 'conexao' :
    status ? 'erro_http' : 'erro_de_consulta';
  return { ticketId, path, reason, ...(status ? { status } : {}) };
}

export function glpiConfig(env = process.env): GlpiConfig {
  const list = (value: string | undefined, fallback: string) =>
    (value ?? fallback)
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
  const numbers = (value: string | undefined, fallback: string) =>
    list(value, fallback)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
  const bounded = (value: string | undefined, fallback: number, min: number, max: number) => {
    const n = Number(value ?? fallback);
    return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    url: (env.GLPI_URL || "").replace(/\/+$/, ""),
    appToken: env.GLPI_APP_TOKEN || "",
    userToken: env.GLPI_USER_TOKEN || "",
    groups: list(env.GLPI_GROUPS, "JURIDICO CONTRATOS;JURIDICO REVISÃO"),
    groupIds: numbers(env.GLPI_GROUP_IDS, ""),
    // CommonITILActor: 1 requester, 2 assigned, 3 observer. Default: tickets assigned to the groups.
    actorTypes: numbers(env.GLPI_ACTOR_TYPES, "2"),
    timeoutMs: bounded(env.GLPI_TIMEOUT_MS, 30000, 1000, 60000),
    maxTickets: bounded(env.GLPI_MAX_TICKETS, 200, 1, 2000),
    pageSize: bounded(env.GLPI_PAGE_SIZE, 50, 5, 200),
    retries: bounded(env.GLPI_RETRIES, 2, 0, 4),
    includePending: env.GLPI_INCLUDE_PENDING === "true",
    maxPending: bounded(env.GLPI_MAX_PENDING,200,1,2000),
    includeOpen: env.GLPI_INCLUDE_OPEN === "true",
    maxOpen: bounded(env.GLPI_MAX_OPEN,2000,1,10000),
  };
}
export function configProblems(config: GlpiConfig) {
  const problems: string[] = [];
  // HTTPS is mandatory; plain HTTP is accepted only on loopback (local test doubles).
  if (
    !/^https:\/\/[^\s/]+(?:\/[^\s]*)?\/apirest\.php$/.test(config.url) &&
    !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/[^\s]*)?\/apirest\.php$/.test(config.url)
  )
    problems.push("GLPI_URL deve ser o endereço HTTPS terminado em /apirest.php");
  if (!config.appToken) problems.push("GLPI_APP_TOKEN não configurado no servidor");
  if (!config.userToken) problems.push("GLPI_USER_TOKEN não configurado no servidor");
  if (!config.groups.length && !config.groupIds.length) problems.push("Nenhum grupo autorizado configurado");
  return problems;
}

export class GlpiError extends Error {
  constructor(
    message: string,
    public retriable = false,
    public status?: number,
  ) {
    super(message);
  }
}
const normalizeName = (s: string) =>
  String(s || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();

export class GlpiClient {
  private session = "";
  constructor(
    private config: GlpiConfig,
    private fetchImpl: typeof fetch = fetch,
  ) {}
  private sanitize(text: string) {
    let out = String(text || "");
    for (const secret of [this.config.appToken, this.config.userToken, this.session])
      if (secret) out = out.split(secret).join("[oculto]");
    return out.slice(0, 300);
  }
  async get(path: string, params: Record<string, string> = {}, signal?: AbortSignal) {
    // Restrict both the HTTP verb and the resource, even if a future caller passes a new path.
    // Session creation/termination changes only this integration's API session.
    const allowed = /^(?:initSession|killSession|getMyProfiles|getActiveProfile|getMyEntities|getActiveEntities|listSearchOptions\/Ticket|search\/Ticket|Group(?:\/\d+(?:\/Group_Ticket)?)?|Ticket\/\d+(?:\/(?:ITILFollowup|ITILSolution|TicketTask|TicketValidation|Document_Item|Group_Ticket|Log))?|(?:ITILFollowup|ITILSolution|TicketTask|TicketValidation)\/\d+\/Document_Item|TicketValidation\/\d+|Document_Item|Document\/\d+)$/;
    if (!allowed.test(path))
      throw new GlpiError("Recurso bloqueado: a integração GLPI permite apenas as consultas de leitura previstas.");
    const url = new URL(this.config.url + "/" + path.replace(/^\/+/, ""));
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const headers: Record<string, string> = {
      "App-Token": this.config.appToken,
      Accept: "application/json",
    };
    if (path === "initSession") headers.Authorization = "user_token " + this.config.userToken;
    else headers["Session-Token"] = this.session;
    let last: unknown;
    for (let attempt = 0; attempt <= this.config.retries; attempt++) {
      signal?.throwIfAborted();
      try {
        const timeout = AbortSignal.timeout(this.config.timeoutMs);
        const res = await this.fetchImpl(url, {
          method: "GET",
          headers,
          redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        const text = await res.text();
        let body: any = null;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          throw new GlpiError("Resposta do GLPI não é JSON (" + res.status + ").", res.status >= 500, res.status);
        }
        if (res.status === 200 || res.status === 206)
          return { body, range: res.headers.get("Content-Range") || "" };
        const code = Array.isArray(body) ? String(body[0]) : "HTTP_" + res.status;
        if (code === "ERROR_RANGE_EXCEED_TOTAL") return { body: [], range: "" };
        const retriable = res.status >= 500 || res.status === 429;
        throw new GlpiError(
          "GLPI respondeu " + res.status + " " + this.sanitize(code) +
            (Array.isArray(body) && body[1] ? ": " + this.sanitize(body[1]) : ""),
          retriable, res.status,
        );
      } catch (error: any) {
        last = error;
        const retriable =
          error instanceof GlpiError ? error.retriable : error?.name === "TimeoutError" || error?.name === "TypeError";
        if (signal?.aborted || !retriable || attempt === this.config.retries) break;
        await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
      }
    }
    if (last instanceof GlpiError) throw last;
    const e: any = last;
    throw new GlpiError(
      e?.name === "TimeoutError" ? `Tempo limite de ${this.config.timeoutMs/1000}s excedido na consulta GLPI ${path}.` : "Falha de comunicação com o GLPI na consulta " + path + ": " + this.sanitize(e?.message) + (/^[A-Z0-9_]+$/.test(e?.cause?.code||'')?' ('+e.cause.code+')':''),
    );
  }
  async open(signal?: AbortSignal) {
    const { body } = await this.get("initSession", {}, signal);
    if (!body?.session_token) throw new GlpiError("GLPI não retornou session_token.");
    this.session = String(body.session_token);
  }
  /** Documented GLPI GET /Document/:id?alt=media; credentials stay on the server. */
  async downloadDocument(id: string, signal: AbortSignal, maxBytes = 20 * 1024 * 1024) {
    if (!/^\d+$/.test(id) || !this.session) throw new GlpiError("Documento ou sessão GLPI inválidos.");
    let response: Response;
    try {
      response = await this.fetchImpl(this.config.url + "/Document/" + id + "?alt=media", {
        method: "GET",
        headers: { "App-Token": this.config.appToken, "Session-Token": this.session, Accept: "application/octet-stream" },
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(this.config.timeoutMs)]),
      });
    } catch (error: any) {
      throw new GlpiError("Falha ao baixar documento do GLPI: " + this.sanitize(error?.message));
    }
    if (response.status !== 200 || /json|text\/html/i.test(response.headers.get("content-type") || "")) {
      await response.body?.cancel();
      throw new GlpiError("O GLPI não disponibilizou o arquivo para download (HTTP " + response.status + "). Confira a permissão de leitura dos documentos.");
    }
    if (Number(response.headers.get("content-length")) > maxBytes) {
      await response.body?.cancel();
      throw new GlpiError("Anexo excede o limite de download de 20 MB.");
    }
    if (!response.body) throw new GlpiError("O GLPI retornou um arquivo vazio.");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) {
          await reader.cancel();
          throw new GlpiError("Anexo excede o limite de download de 20 MB.");
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    if (!size) throw new GlpiError("O GLPI retornou um arquivo vazio.");
    return Buffer.concat(chunks);
  }
  async close() {
    if (!this.session) return;
    try {
      await this.get("killSession", {}, AbortSignal.timeout(2000));
    } catch {
      /* The session expires on the GLPI side; closing failures never hide the import result. */
    } finally {
      this.session = "";
    }
  }
  /** Reads every page of a list endpoint using range + Content-Range ("0-49/200"). */
  async list(path: string, params: Record<string, string>, max: number, signal?: AbortSignal) {
    const items: any[] = [];
    for (let start = 0; items.length < max; ) {
      const end = Math.min(start + this.config.pageSize, max) - 1;
      const { body, range } = await this.get(path, { ...params, range: `${start}-${end}` }, signal);
      if (!Array.isArray(body)) throw new GlpiError("Lista inválida na consulta GLPI " + path + ".");
      const page = body;
      items.push(...page);
      const total = Number(/\/(\d+)$/.exec(range)?.[1]);
      if (!page.length || (Number.isFinite(total) ? start + page.length >= total : page.length < end - start + 1)) break;
      start += page.length;
      if (start > 100_000) throw new GlpiError("Paginação do GLPI não terminou.");
    }
    return items.slice(0, max);
  }
}

const timelineTypes = ["ITILFollowup", "TicketTask", "ITILSolution", "TicketValidation"] as const;

async function recoverApprovalTimeline(
  client: GlpiClient,
  ticketId: string,
  signal: AbortSignal,
  documentIds: Set<string>,
  documentLinks: Record<string, string[]>,
  messageAuthors: Record<string, string>,
  followups: RawTicket["followups"],
) {
  let logs: any[];
  try {
    logs = await client.list(`Ticket/${ticketId}/Log`, {}, Infinity, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return;
  }
  const approvalLogs = logs.filter(entry => String(entry?.itemtype_link || "") === "TicketValidation");
  if (!approvalLogs.length) return;
  const parseSec = (d: string) => Date.parse(String(d || "").replace(" ", "T") + "Z");
  const minutes = [...new Set(approvalLogs.map(entry => String(entry.date_mod || "").slice(0, 16)).filter(m => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(m)))];
  const candidateLinks: any[] = [];
  for (const minute of minutes) {
    try {
      const items = await client.list("Document_Item", { "searchText[itemtype]": "TicketValidation", "searchText[date_creation]": minute }, 200, signal);
      candidateLinks.push(...items.filter(item => String(item?.itemtype || "") === "TicketValidation"));
    } catch (error) {
      if (signal.aborted) throw error;
      return;
    }
  }
  const matchedValidationIds = new Set<string>();
  const verifiedValidations = new Map<string, boolean>();
  const logDocs = new Map<string, string[]>();
  for (const entry of approvalLogs) {
    const logId = String(entry.id || "");
    if (!/^\d+$/.test(logId)) continue;
    const logTime = parseSec(entry.date_mod);
    const userId = /\((\d+)\)\s*$/.exec(String(entry.user_name || ""))?.[1];
    const matched = candidateLinks.filter(item => {
      const itemTime = parseSec(item.date_creation || item.date_mod);
      const closeEnough = Number.isFinite(logTime) && Number.isFinite(itemTime) && Math.abs(logTime - itemTime) <= 15000;
      return closeEnough && (!userId || String(item.users_id) === userId);
    });
    for (const item of matched) {
      const validationId = String(item.items_id);
      if (!/^\d+$/.test(validationId)) continue;
      if (!verifiedValidations.has(validationId)) {
        try {
          const { body } = await client.get(`TicketValidation/${validationId}`, {}, signal);
          verifiedValidations.set(validationId, String(body?.tickets_id) === ticketId && Number(body?.is_private) !== 1);
        } catch (error) {
          if (signal.aborted) throw error;
          verifiedValidations.set(validationId, false);
        }
      }
      if (!verifiedValidations.get(validationId)) continue;
      matchedValidationIds.add(validationId);
      const docId = String(item.documents_id || "");
      if (/^\d+$/.test(docId)) {
        const list = logDocs.get(logId) ?? [];
        if (!list.includes(docId)) list.push(docId);
        logDocs.set(logId, list);
      }
    }
  }
  for (const validationId of matchedValidationIds) {
    try {
      const items = await client.list("Document_Item", { "searchText[itemtype]": "TicketValidation", "searchText[items_id]": validationId }, 200, signal);
      for (const item of items) {
        if (String(item?.itemtype || "") !== "TicketValidation" || String(item?.items_id || "") !== validationId) continue;
        const docId = String(item.documents_id || "");
        if (!/^\d+$/.test(docId)) continue;
        const alreadyLinked = [...logDocs.values()].some(ids => ids.includes(docId));
        if (!alreadyLinked) {
          const itemTime = parseSec(item.date_creation || item.date_mod);
          const bestLog = approvalLogs
            .filter(e => /^\d+$/.test(String(e.id || "")))
            .sort((a, b) => Math.abs(parseSec(a.date_mod) - itemTime) - Math.abs(parseSec(b.date_mod) - itemTime))[0];
          if (bestLog) {
            const logId = String(bestLog.id);
            const list = logDocs.get(logId) ?? [];
            if (!list.includes(docId)) list.push(docId);
            logDocs.set(logId, list);
          }
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
    }
  }
  for (const entry of approvalLogs) {
    const logId = String(entry.id || "");
    if (!/^\d+$/.test(logId)) continue;
    const messageId = "TicketValidation:" + logId;
    const content = String(entry.new_value || "").trim();
    const author = String(entry.user_name || "").replace(/\s*\(\d+\)\s*$/, "").trim();
    if (author && !/^\d+$/.test(author)) messageAuthors[messageId] = author;
    const docs = logDocs.get(logId) || [];
    for (const docId of docs) {
      documentIds.add(docId);
      const linked = documentLinks[messageId] ??= [];
      if (!linked.includes(docId)) linked.push(docId);
    }
    if (documentLinks[messageId]?.length) {
      followups.push({
        id: messageId,
        date: String(entry.date_mod || ""),
        content,
        private: false,
      });
    }
  }
  // Recovery can prove individual links, but cannot enumerate all approvals.
}

/** Ticket-scoped metadata remains available to profiles without generic Document access.
 * A missing/malformed inventory never proves that a ticket has no attachments. */
export async function associatedTicketDocuments(client: GlpiClient, ticketId: string, signal: AbortSignal) {
  const {body} = await client.get(`Ticket/${ticketId}`, {with_documents: "true"}, signal);
  if (String(body?.id) !== ticketId || !Array.isArray(body?._documents) ||
      body._documents.some((doc: any) => !doc || !/^\d+$/.test(String(doc.id)) ||
        typeof doc.filename !== "string" || typeof doc.mime !== "string" ||
        (doc.is_deleted !== undefined && Number(doc.is_deleted) !== 0)))
    throw new GlpiError("Inventário de anexos do chamado inválido ou indisponível.");
  return new Map<string, any>(body._documents.map((doc: any) => [String(doc.id), doc]));
}

/** Enumerate attachments only through the ticket and its accessible timeline entries. */
export async function readTicketTimeline(client: GlpiClient, ticketId: string, signal: AbortSignal, globalValidation?: unknown,
  onFailure?: (failure: GlpiFailure) => void) {
  const documentIds = new Set<string>();
  const documentLinks: Record<string, string[]> = {};
  const messageAuthors: Record<string, string> = {};
  const followups: RawTicket["followups"] = [];
  let complete = true;
  const skipApprovals = String(globalValidation) === "1";
  let approvalsPartial = false;
  let deniedDocumentLinks = false;
  let entriesComplete = true;
  let privateEntries = false;
  let documentMetadata = new Map<string, any>();
  const deniedFailures: GlpiFailure[] = [];
  let deniedNonApprovalLinks = false;
  let deniedApprovalLinks = false;
  const list = async (path: string, approval: boolean) => {
    try {
      return await client.list(path, path.endsWith("/Document_Item") ? {} : {expand_dropdowns: "true"}, Infinity, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      if (path.endsWith("/Document_Item") && error instanceof GlpiError && error.status === 403) {
        deniedDocumentLinks = true;
        if (approval) deniedApprovalLinks = true;
        else deniedNonApprovalLinks = true;
        deniedFailures.push(glpiFailure(ticketId, path, error, signal));
        return [];
      }
      onFailure?.(glpiFailure(ticketId, path, error, signal));
      if (!path.endsWith("/Document_Item")) entriesComplete = false;
      if (approval) approvalsPartial = true;
      if (!(approval && error instanceof GlpiError && error.status === 403)) complete = false;
      return [];
    }
  };
  const collect = async (path: string, messageId: string, approval = false) => {
    for (const link of await list(path, approval)) {
      const id = String(link.documents_id);
      if (!/^\d+$/.test(id)) continue;
      documentIds.add(id);
      const linked = documentLinks[messageId] ??= [];
      if (!linked.includes(id)) linked.push(id);
    }
  };
  await collect(`Ticket/${ticketId}/Document_Item`, "initial");
  for (const type of timelineTypes) {
    const approval = type === "TicketValidation";
    if (approval && skipApprovals) continue;
    for (const entry of await list(`Ticket/${ticketId}/${type}`, approval)) {
      const id = String(entry?.id);
      if (!/^\d+$/.test(id) || (entry.is_private !== undefined && ![0,1].includes(Number(entry.is_private)))) {
        entriesComplete = false;
        if (approval) approvalsPartial = true;
        else complete = false;
        continue;
      }
      const content = String(entry.content || "");
      const messageId = type === "ITILFollowup" ? id : type + ":" + id;
      if (Number(entry.is_private) === 1) privateEntries = true;
      if (Number(entry.is_private) !== 1) await collect(`${type}/${id}/Document_Item`, messageId, approval);
      const author = typeof entry.users_id === "string" ? entry.users_id.trim() : "";
      if (author && !/^\d+$/.test(author)) messageAuthors[messageId] = author;
      if (content || documentLinks[messageId]?.length) followups.push({
        id: messageId,
        date: String(entry.date || entry.date_creation || ""),
        content,
        private: Number(entry.is_private) === 1,
      });
    }
  }
  if (deniedDocumentLinks) {
    try {
      const associated = await associatedTicketDocuments(client, ticketId, signal);
      // This account may see private attachments. Kedu deliberately excludes them.
      // Without per-message links, admit unassigned files only when every timeline entry
      // was enumerated and none is private. Do not invent origins from dates or names.
      if (entriesComplete && !privateEntries) {
        for (const id of documentIds) if (!associated.has(id)) complete = false;
        for (const id of associated.keys()) documentIds.add(id);
      } else {
        if (deniedNonApprovalLinks) complete = false;
        if (deniedApprovalLinks) approvalsPartial = true;
      }
      documentMetadata = new Map([...associated].filter(([id]) => documentIds.has(id)));
    } catch (error) {
      onFailure?.(glpiFailure(ticketId, `Ticket/${ticketId}`, error, signal));
      if (signal.aborted) throw error;
      if (deniedNonApprovalLinks) complete = false;
      if (deniedApprovalLinks) approvalsPartial = true;
    }
  }
  if (approvalsPartial && complete) {
    await recoverApprovalTimeline(client, ticketId, signal, documentIds, documentLinks, messageAuthors, followups);
  }
  if (!complete || approvalsPartial) deniedFailures.forEach(failure => onFailure?.(failure));
  followups.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const approvalCoverage: NonNullable<RawTicket["approvalCoverage"]> = skipApprovals ? "not_required" : approvalsPartial ? "partial" : "complete";
  return {documentIds, documentLinks, documentMetadata, messageAuthors, followups, complete, approvalCoverage};
}

export class RealGlpiSource implements TicketSource {
  mode = "real" as const;
  failures: string[] = [];
  reused = 0;
  failureDetails: GlpiFailure[] = [];
  batch?: TicketSource['batch'];
  constructor(
    private config: GlpiConfig,
    private fetchImpl: typeof fetch = fetch,
    private previouslyImported: string[] = [],
    private previousTickets: ReadonlyMap<string, RawTicket> = new Map(),
    private refreshPartialApprovals = false,
    private batchOptions?: GlpiBatchOptions,
  ) {}
  async readOne(id: string, signal: AbortSignal): Promise<RawTicket> {
    if (!/^\d+$/.test(id)) throw new GlpiError("Número de chamado inválido.");
    const problems = configProblems(this.config);
    if (problems.length) throw new GlpiError(problems.join("; "));
    const client = new GlpiClient(this.config, this.fetchImpl);
    await client.open(signal);
    try {
      const groups = await this.groups(client, signal);
      const actors = await client.list(`Ticket/${id}/Group_Ticket`, {}, Infinity, signal);
      const authorized = groups.filter(group => actors.some(actor =>
        Number(actor.groups_id) === group.id && this.config.actorTypes.includes(Number(actor.type))));
      if (!authorized.length) throw new GlpiError("Chamado fora dos grupos autorizados.");
      return await this.ticket(client, id, authorized.map(group => group.name), signal);
    } finally {
      await client.close();
    }
  }
  async read(signal: AbortSignal) {
    this.failures = [];
    this.reused = 0;
    this.failureDetails = [];
    this.batch = undefined;
    const problems = configProblems(this.config);
    if (problems.length) throw new GlpiError("Configuração do GLPI incompleta: " + problems.join("; ") + ".");
    const client = new GlpiClient(this.config, this.fetchImpl);
    await client.open(signal);
    try {
      const groups = await this.groups(client, signal);
      const ids = new Map<string, Set<string>>();
      let selected: string[];
      if (this.batchOptions?.pending?.length) {
        // Resume the saved work list; authorization is still checked against GLPI.
        selected = [...this.batchOptions.pending];
      } else {
      for (const group of groups) {
        for (const id of await this.recentIds(client, group.id, signal)) {
          ids.set(id, (ids.get(id) || new Set()).add(group.name));
        }
      }
      selected = [...ids.keys()].sort((a, b) => BigInt(a) > BigInt(b) ? -1 : BigInt(a) < BigInt(b) ? 1 : 0).slice(0, this.config.maxTickets);
      // Separate quota: an older pending ticket must not be displaced by recent closed tickets.
      if(this.config.includePending)for(const pending of await this.statusIds(client,groups,signal)){
        ids.set(pending.id,new Set([...(ids.get(pending.id)||[]),...pending.groups]));
        if(!selected.includes(pending.id))selected.push(pending.id);
      }
      if(this.config.includeOpen)for(const status of ["1","2","3"]){
        for(const open of await this.statusIds(client,groups,signal,status)){
          ids.set(open.id,new Set([...(ids.get(open.id)||[]),...open.groups]));
          if(!selected.includes(open.id))selected.push(open.id);
        }
      }
      // Refresh imported tickets outside the recent window, including reopened tickets.
      for(const id of this.previouslyImported)
        if(!selected.includes(id)&&/^\d+$/.test(id))selected.push(id);
      }
      const tickets: RawTicket[] = [];
      let cursor = 0;
      const limit = this.batchOptions ? Math.max(1, Math.min(100, Math.floor(this.batchOptions.limit) || 100)) : selected.length;
      await Promise.all(Array.from({length: Math.min(4, selected.length, limit)}, async () => {
        while (!signal.aborted && cursor < Math.min(selected.length, limit)) {
          const id = selected[cursor++];
          try {
            const ticketSignal = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
            const allowed = ids.get(id) ?? new Set(await this.authorizedGroups(client, groups, id, ticketSignal));
            if (allowed.size) tickets.push(await this.ticket(client, id, [...allowed], ticketSignal, this.previousTickets.get(id)));
          } catch (error) {
            this.failures.push(id);
            this.recordFailure(glpiFailure(id, `Ticket/${id}`, error, signal));
          }
        }
      }));
      if (this.batchOptions) this.batch = { remaining: selected.slice(cursor), total: selected.length, attempted: cursor };
      else if (signal.aborted) this.failures.push(...selected.slice(cursor));
      if (!this.batchOptions && !tickets.length && this.failures.length) {
        signal.throwIfAborted();
        throw new GlpiError(`Não foi possível atualizar os chamados GLPI (${this.failures.length} falha(s)).`);
      }
      const order = new Map(selected.map((id, i) => [id, i]));
      tickets.sort((a, b) => order.get(a.externalId)! - order.get(b.externalId)!);
      return tickets;
    } finally {
      await client.close();
    }
  }
  private recordFailure(failure: GlpiFailure) {
    // Bounded diagnostics; coverage and failed IDs remain complete separately.
    if (this.failureDetails.length < 100) this.failureDetails.push(failure);
  }
  private async authorizedGroups(client: GlpiClient, groups: {id:number;name:string}[], id: string, signal: AbortSignal) {
    const links = await client.list(`Ticket/${id}/Group_Ticket`, {}, Infinity, signal);
    return groups.filter(g => links.some(l => Number(l.groups_id) === g.id && String(l.tickets_id) === id &&
      this.config.actorTypes.includes(Number(l.type)))).map(g => g.name);
  }
  private async statusIds(client:GlpiClient,groups:{id:number;name:string}[],signal:AbortSignal,statusValue="4"){
    const {body:options}=await client.get("listSearchOptions/Ticket",{},signal);
    const field=(name:string)=>Object.entries(options||{}).find(([,v]:any)=>v?.table==="glpi_tickets" && v?.field===name)?.[0];
    const status=field("status"),idField=field("id");
    if(!status || !idField)throw new GlpiError("Não foi possível identificar os filtros de status do GLPI.");
    // Discover the assigned-group search option; do not confuse requester,
    // observer or task groups. Membership is still rechecked for every result.
    const assignedGroup=this.config.actorTypes.length===1&&this.config.actorTypes[0]===2?Object.entries(options||{}).find(([,v]:any)=>v?.table==='glpi_groups'&&v?.field==='completename'&&/^(?:GRUPO T[ÉE]CNICO|GRUPO ATRIBU[ÍI]DO|ASSIGNED GROUP|ASSIGNED TO GROUP|GROUPE ATTRIBU[ÉE])$/i.test(String(v.name||'').trim()))?.[0]:undefined;
    const groupCriteria:Record<string,string>={};
    if(assignedGroup)groups.forEach((group,i)=>{
      const prefix=`criteria[1][criteria][${i}]`;
      groupCriteria[prefix+'[field]']=assignedGroup;
      groupCriteria[prefix+'[searchtype]']='equals';
      groupCriteria[prefix+'[value]']=String(group.id);
      if(i)groupCriteria[prefix+'[link]']='OR';
    });
    if(assignedGroup)groupCriteria['criteria[1][link]']='AND';
    const found:{id:string;groups:string[]}[]=[];const seen=new Set<string>();
    for(let start=0;start<10000;){
      const {body}=await client.get("search/Ticket",{"criteria[0][field]":status,"criteria[0][searchtype]":"equals","criteria[0][value]":statusValue,...groupCriteria,"forcedisplay[0]":idField,"forcedisplay[1]":status,sort:idField,order:"DESC",range:`${start}-${start+this.config.pageSize-1}`},signal);
      // GLPI omits `data` entirely when a status has zero results.
      if(body?.totalcount===0 && body?.count===0 && body.data===undefined && start===0)return found;
      if(!Array.isArray(body?.data))throw new GlpiError("Resposta de pesquisa de status inválida.");
      for(const row of body.data){
        const id=String(row[idField]??"");
        if(!/^\d+$/.test(id)||String(row[status])!==statusValue)throw new GlpiError("O GLPI não respeitou o filtro de status dos chamados.");
        if(seen.has(id))throw new GlpiError("Paginação repetida na pesquisa de status.");seen.add(id);
        let allowed: string[];
        try { allowed = await this.authorizedGroups(client, groups, id, signal); }
        catch (error) {
          if (signal.aborted) throw error;
          this.failures.push(id);
          continue;
        }
        if(allowed.length)found.push({id,groups:allowed});
        const limit=statusValue==="4"?(this.config.maxPending||200):(this.config.maxOpen||2000);
        if(found.length>limit)throw new GlpiError(`Limite de chamados do status ${statusValue} atingido. Aumente ${statusValue==="4"?"GLPI_MAX_PENDING":"GLPI_MAX_OPEN"} antes de sincronizar para não omitir chamados.`);
      }
      start+=body.data.length;
      if(!body.data.length || (Number.isFinite(Number(body.totalcount))?start>=Number(body.totalcount):body.data.length<this.config.pageSize))return found;
    }
    throw new GlpiError("Limite de pesquisa de status atingido; sincronização interrompida.");
  }
  /** Ask GLPI to sort by ticket number BEFORE pagination, not by the association's ID.
   * Newest means highest ticket ID, not the date of its last edit or group assignment.
   * N unique tickets per group suffice to obtain the global top N across the groups. */
  private async recentIds(client: GlpiClient, groupId: number, signal: AbortSignal) {
    const selected = new Set<string>();
    const scanLimit = 10000;
    let previous: bigint | null = null;
    for (let start = 0; start < scanLimit;) {
      const end = Math.min(start + this.config.pageSize, scanLimit) - 1;
      const requested = end - start + 1;
      const { body, range } = await client.get(`Group/${groupId}/Group_Ticket`, {
        sort: "tickets_id", order: "DESC", range: `${start}-${end}`,
      }, signal);
      if (!Array.isArray(body)) throw new GlpiError("Lista de vínculos GLPI inválida; seleção dos recentes interrompida.");
      for (const link of body) {
        const id = String(link.tickets_id);
        if (!/^\d+$/.test(id)) throw new GlpiError("Vínculo GLPI sem número de chamado válido.");
        const numericId = BigInt(id);
        if (previous !== null && numericId > previous)
          throw new GlpiError("GLPI não respeitou a ordenação dos chamados recentes; importação interrompida.");
        previous = numericId;
        if (Number(link.groups_id) === groupId && this.config.actorTypes.includes(Number(link.type))) selected.add(id);
      }
      if (selected.size >= this.config.maxTickets) return [...selected].slice(0, this.config.maxTickets);
      const totalMatch = /\/(\d+)$/.exec(range);
      start += body.length;
      if (!body.length || (totalMatch ? start >= Number(totalMatch[1]) : body.length < requested))
        return [...selected];
    }
    throw new GlpiError("Limite de vínculos atingido ao selecionar chamados recentes; revise os filtros antes de importar.");
  }
  private async groups(client: GlpiClient, signal: AbortSignal) {
    const out: { id: number; name: string }[] = [];
    for (const id of this.config.groupIds) {
      const { body } = await client.get(`Group/${id}`, {}, signal);
      out.push({ id, name: String(body?.completename || body?.name || "Grupo " + id) });
    }
    for (const name of this.config.groups) {
      const found = await client.list("Group", { "searchText[name]": name }, 200, signal);
      const exact = found.filter(
        (g) => normalizeName(g.name) === normalizeName(name) || normalizeName(g.completename) === normalizeName(name),
      );
      if (exact.length !== 1)
        throw new GlpiError(
          exact.length
            ? `Mais de um grupo GLPI corresponde a "${name}"; configure GLPI_GROUP_IDS.`
            : `Grupo "${name}" não encontrado ou sem permissão de leitura para o token informado.`,
        );
      if (!out.some((g) => g.id === Number(exact[0].id))) out.push({ id: Number(exact[0].id), name });
    }
    return out;
  }
  private async ticket(client: GlpiClient, id: string, groups: string[], signal: AbortSignal, previous?: RawTicket): Promise<RawTicket> {
    const { body: t } = await client.get(`Ticket/${id}`, { expand_dropdowns: "true" }, signal);
    if (!t || String(t.id) !== id) throw new GlpiError("Resposta inválida para o chamado GLPI " + id);
    const updated = String(t.date_mod || "");
    // Approvals once refused (403) are read again, at most once a day: the token's rights may change without the
    // ticket changing, but rereading them on every sync costs the slow approval recovery for each such ticket.
    const sinceApprovalRetry = Date.now() - Date.parse(previous?.approvalsRetried || "");
    const approvalsSettled = previous?.approvalCoverage !== "partial" ||
      (!this.refreshPartialApprovals && sinceApprovalRetry >= 0 && sinceApprovalRetry < 86400000);
    if (previous?.timelineCoverage === "complete" && approvalsSettled && updated && previous.updated === updated) {
      this.reused++;
      return { ...previous, groups, status: String(t.status ?? ""), priority: String(t.priority ?? ""), ...ticketDeadlines(t) };
    }
    const timeline = await readTicketTimeline(client, id, signal, t.global_validation, failure => this.recordFailure(failure));
    const documents: RawTicket["documents"] = [];
    let documentsAvailable = timeline.complete;
    let associated: Map<string, any> | undefined;
    for (const documentId of timeline.documentIds) {
      try {
        let doc = timeline.documentMetadata.get(documentId);
        if (!doc) {
          try { doc = (await client.get(`Document/${documentId}`, {}, signal)).body; }
          catch (error) {
            if (!(error instanceof GlpiError) || error.status !== 403) throw error;
            associated ??= await associatedTicketDocuments(client, id, signal);
            doc = associated.get(documentId);
            if (!doc) throw new GlpiError("Anexo não encontrado no inventário atual do chamado.");
          }
        }
        documents.push({
          id: documentId,
          name: String(doc?.filename || doc?.name || "documento"),
          mime: String(doc?.mime || ""),
          sha1: String(doc?.sha1sum || ""),
        });
      } catch (error) {
        this.recordFailure(glpiFailure(id, `Document/${documentId}`, error, signal));
        if (signal.aborted) throw error;
        documentsAvailable = false;
        documents.push({id: documentId, name: "Documento " + documentId, mime: "", sha1: ""});
      }
    }
    const suspiciousEmpty = previous?.timelineCoverage !== "complete" && previous?.documentsAvailable === false &&
      previous.documents.length > 0 && !documents.length && !timeline.followups.length;
    const incomplete = !documentsAvailable || suspiciousEmpty;
    const result: RawTicket = {
      externalId: String(t?.id ?? id),
      title: String(t?.name || ""),
      status: String(t?.status ?? ""),
      priority: String(t?.priority ?? ""),
      created: String(t?.date || t?.date_creation || ""),
      updated,
      category: String(t?.itilcategories_id || ""),
      groups,
      content: String(t?.content || ""),
      followups: timeline.followups,
      documentLinks: timeline.documentLinks,
      messageAuthors: timeline.messageAuthors,
      documents,
      documentsAvailable: !incomplete,
      approvalCoverage: timeline.approvalCoverage,
      timelineCoverage: incomplete ? "partial" : "complete",
      ...ticketDeadlines(t),
      ...(timeline.approvalCoverage === "partial" ? { approvalsRetried: new Date().toISOString() } : {}),
    };
    return previous && (incomplete || timeline.approvalCoverage === "partial")
      ? preserveTimeline(result, previous, !incomplete) : result;
  }
}

/** Fictitious tickets for the local demonstration; same shape as the real source. */
export class DemoTicketSource implements TicketSource {
  mode = "demo" as const;
  async read(signal: AbortSignal): Promise<RawTicket[]> {
    signal.throwIfAborted();
    const form = (fields: [string, string][]) =>
      "&lt;div&gt;" + fields.map(([k, v]) => `&lt;p&gt;&lt;b&gt;${k}:&lt;/b&gt; ${v}&lt;/p&gt;`).join("") + "&lt;/div&gt;";
    return [
      {
        externalId: "DEMO-1",
        title: "JURIDICO : SOLICITAÇÃO DE ADITIVO DE CONTRATO PARA ESCOLAS",
        status: "2",
        created: "2026-10-16 10:58:00",
        updated: "2026-10-16 11:02:00",
        category: "MeF advogados > Juridico > CONTRATOS",
        groups: ["JURIDICO CONTRATOS"],
        content: form([
          ["RAZÃO SOCIAL", "Colégio Horizonte Educação Ltda."],
          ["CNPJ", "10.234.567/0001- 90"],
          ["MOTIVO DO ADITIVO", "Alteração de data da vigência de contrato"],
          [
            "OBSERVAÇÕES OU CONSIDERAÇÕES ADICIONAIS",
            "O início de contrato precisa ser alterado de Outubro/2026 para Novembro/2026 (exemplo fictício).",
          ],
          ["ANEXOS", "Documento anexado"],
        ]),
        followups: [],
        documents: [
          { id: "d1", name: "CONTRATO EDUCACIONAIS 2026.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", sha1: "" },
          { id: "d2", name: "PRIMEIRO ADITIVO - EXEMPLO.pdf", mime: "application/pdf", sha1: "" },
        ],
        documentsAvailable: true,
      },
      {
        externalId: "DEMO-2",
        title: "JURIDICO : SOLICITAÇÃO DE ADITIVO DE CONTRATO PARA ESCOLAS",
        status: "2",
        created: "2026-10-17 09:00:00",
        updated: "2026-10-17 09:00:00",
        category: "MeF advogados > Juridico > CONTRATOS",
        groups: ["JURIDICO REVISÃO"],
        content: form([
          ["RAZÃO SOCIAL", "Escola Fictícia Não Cadastrada Ltda."],
          ["CNPJ", "11.444.777/0001-61"],
          ["MOTIVO DO ADITIVO", "Alteração de conta bancária"],
          ["OBSERVAÇÕES OU CONSIDERAÇÕES ADICIONAIS", "Nova conta informada no anexo (exemplo fictício)."],
        ]),
        followups: [{ id: "f1", date: "2026-10-17 10:00:00", content: "Anexo enviado em resposta (fictício).", private: false }],
        documents: [],
        documentsAvailable: true,
      },
    ];
  }
}
export const ticketHash = (t: RawTicket) =>
  createHash("sha256")
    .update(JSON.stringify([t.title, t.status, t.priority, t.content, t.followups, t.documents, t.groups, ...(t.documentsAvailable ? [] : [false])]))
    .digest("hex");
