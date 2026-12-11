import { useEffect, useState } from "react";
import { Download, ArrowUpRight } from "lucide-react";
import { PeriodChanges } from "./PeriodChanges";
import { glpiStatusLabel } from "../shared/glpi-ticket-meta";
const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(
    new Date(),
  );
const number = (n: number | null | undefined) =>
  n == null
    ? "—"
    : new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(n);
const date = (s?: string) =>
  s ? s.slice(0, 10).split("-").reverse().join("/") : "—";
const delta = (a: number, b: number) =>
  b
    ? `${a - b >= 0 ? "+" : ""}${number(((a - b) / b) * 100)}%`
    : a
      ? "Sem base anterior"
      : "Sem variação";
export function Reports({
  users,
  canExport,
  open,
}: {
  users: any[];
  canExport: boolean;
  open: (id: string) => void;
}) {
  const [from, setFrom] = useState(today().slice(0, 7) + "-01"),
    [to, setTo] = useState(today());
  const [owner, setOwner] = useState(""),
    [type, setType] = useState(""),
    [category, setCategory] = useState(""),
    [status, setStatus] = useState(""),
    [compare, setCompare] = useState(true);
  const [report, setReport] = useState<any>(null),
    [error, setError] = useState(""),
    [shown, setShown] = useState(30);
  const [group, setGroup] = useState("auto");
  const [options, setOptions] = useState<any>({ types: [], categories: [] });
  const params = new URLSearchParams({
    from,
    to,
    owner,
    type,
    category,
    status,
    group,
  }).toString();
  useEffect(() => {
    const c = new AbortController();
    setError("");
    setReport(null);
    setShown(30);
    fetch("/api/reports?" + params, { signal: c.signal })
      .then(async (r) => {
        const b = await r.json();
        if (!r.ok) throw Error(b.error || "Relatório indisponível.");
        setReport(b);
        setOptions((old: any) => ({
          types: b.management.filterOptions.types.length
            ? b.management.filterOptions.types
            : old.types,
          categories: b.management.filterOptions.categories.length
            ? b.management.filterOptions.categories
            : old.categories,
        }));
      })
      .catch((e) => {
        if (e.name !== "AbortError") setError(e.message);
      });
    return () => c.abort();
  }, [params]);
  const m = report?.management,
    t = m?.totals,
    p = m?.previous;
  const link = (r: any) =>
    r.id ? (
      <button className="text-button" onClick={() => open(r.id)}>
        #{r.glpi_id}
        <ArrowUpRight size={14} />
      </button>
    ) : (
      <span>#{r.glpi_id} · sem demanda vinculada</span>
    );
  const ranking = (title: string, rows: any[], hint: string) => (
    <section className="panel">
      <h2>{title}</h2>
      <p className="muted">{hint}</p>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Chamado</th>
              <th>Tipo / organização</th>
              <th>Abertura</th>
              <th>Dias corridos</th>
              <th>SLA</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.glpi_id}>
                <td>{link(r)}</td>
                <td>
                  {r.type}
                  <small className="block muted">{r.school}</small>
                </td>
                <td>{date(r.glpi_created)}</td>
                <td>
                  <strong>{number(r.days)}</strong>
                </td>
                <td>{r.sla}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <p className="empty-text">Nenhum chamado com datas suficientes.</p>
      )}
    </section>
  );
  return (
    <div className="reports-workspace">
      <section className="panel report-filters">
        <div className="panel-heading">
          <div>
            <h2>Operação dos chamados GLPI</h2>
            <p className="muted">
              Datas oficiais de abertura, solução e fechamento. O acompanhamento
              interno aparece separadamente.
            </p>
          </div>
          {canExport && (
            <a className="secondary" href={"/api/reports.csv?" + params}>
              <Download size={16} /> Exportar detalhes
            </a>
          )}
        </div>
        <div className="filter-row">
          <label>
            De
            <input
              type="date"
              value={from}
              max={to}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            Até
            <input
              type="date"
              value={to}
              min={from}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <label>
            Agrupamento
            <select value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="auto">Automático</option>
              <option value="day">Dia</option>
              <option value="week">Semana</option>
              <option value="month">Mês</option>
            </select>
          </label>
          <label>
            Responsável no Kedu
            <select value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">Todos</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Tipo
            <select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">Todos os tipos</option>
              {options.types.map((r: any) => (
                <option key={r.name}>{r.name}</option>
              ))}
            </select>
          </label>
          <label>
            Categoria GLPI
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">Todas</option>
              {options.categories.map((r: any) => (
                <option key={r.name}>{r.name}</option>
              ))}
            </select>
          </label>
          <label>
            Status atual no GLPI
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Todos</option>
              {["1", "2", "3", "4", "5", "6"].map((s) => (
                <option key={s} value={s}>
                  {glpiStatusLabel(s)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="inline-checkbox">
          <input
            type="checkbox"
            checked={compare}
            onChange={(e) => setCompare(e.target.checked)}
          />{" "}
          Comparar com o período anterior de mesma duração
        </label>
      </section>
      {error && (
        <p role="alert" className="alert error">
          {error}
        </p>
      )}
      {!m && !error && <p role="status">Calculando indicadores do GLPI…</p>}
      {m && (
        <>
          {compare && (
            <p className="muted">
              Comparação: {date(from)} a {date(to)} × {date(p.range.from)} a{" "}
              {date(p.range.to)}.
            </p>
          )}
          <div className="metric-grid report-metrics">
            {[
              ["Recebidos", "opened", "Pela abertura no GLPI"],
              ["Solucionados", "solved", "Pela data de solução"],
              ["Fechados", "closed", "Pela data de fechamento"],
              [
                "Finalizados únicos",
                "finalized",
                "Solução ou fechamento, sem duplicar",
              ],
            ].map(([label, key, hint]) => (
              <div className="metric" key={key}>
                <div>{label}</div>
                <strong>{number(t[key])}</strong>
                <small>{hint}</small>
                {compare && (
                  <span className="report-delta">
                    {delta(t[key], p.totals[key])} · anterior:{" "}
                    {number(p.totals[key])}
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="report-summary">
            <span>
              <strong>{t.backlog}</strong> abertos atualmente
            </span>
            <span>
              <strong>{t.overdue}</strong> com SLA vencido
            </span>
            <span>
              Saldo de entradas − finalizados:{" "}
              <strong>
                {t.net > 0 ? "+" : ""}
                {t.net}
              </strong>
            </span>
            <span>
              Solução: média <strong>{number(t.average)}</strong> · mediana{" "}
              <strong>{number(t.median)}</strong> · P90{" "}
              <strong>{number(t.p90)}</strong> dias
            </span>
          </div>
          <small className="muted">
            Abertos e SLA vencido são a posição atual, em {date(m.asOf)}; não
            representam uma reconstrução histórica. Duração calculada em dias
            corridos, em {t.timed} chamados com datas válidas.
          </small>
          <section className="panel">
            <h2>Entradas × soluções</h2>
            <p className="muted">
              Agrupamento por{" "}
              {m.grouping === "month"
                ? "mês"
                : m.grouping === "week"
                  ? "semana"
                  : "dia"}
              . Passe sobre as barras para consultar a quantidade.
            </p>
            <div
              className="report-chart"
              role="img"
              aria-label="Chamados recebidos e solucionados por período; dados disponíveis na tabela abaixo"
            >
              {m.series.map((r: any) => {
                const max = Math.max(
                  1,
                  ...m.series.map((x: any) => Math.max(x.opened, x.solved)),
                );
                return (
                  <div
                    className="report-chart-group"
                    key={r.day}
                    title={`${r.day}: ${r.opened} recebidos, ${r.solved} solucionados`}
                  >
                    <div className="report-chart-bars">
                      <i style={{ height: `${(r.opened / max) * 100}%` }} />
                      <i style={{ height: `${(r.solved / max) * 100}%` }} />
                    </div>
                    <small>
                      {r.day.length === 7
                        ? r.day.slice(5)
                        : r.day.slice(5).split("-").reverse().join("/")}
                    </small>
                  </div>
                );
              })}
            </div>
            <p className="chart-legend">
              <span>● Recebidos</span>
              <span>● Solucionados</span>
            </p>
            <details>
              <summary>Consultar números do gráfico</summary>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Período</th>
                      <th>Recebidos</th>
                      <th>Solucionados</th>
                      <th>Fechados</th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.series.map((r: any) => (
                      <tr key={r.day}>
                        <th>{r.day}</th>
                        <td>{r.opened}</td>
                        <td>{r.solved}</td>
                        <td>{r.closed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </section>
          <section className="panel">
            <h2>Desempenho por tipo</h2>
            <p className="muted">
              Todos os tipos identificados. Selecione um tipo para filtrar o
              relatório.
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Tipo</th>
                    <th>Recebidos</th>
                    <th>Finalizados</th>
                    <th>Média (dias)</th>
                    <th>Mediana</th>
                    <th>Dentro do SLA</th>
                  </tr>
                </thead>
                <tbody>
                  {m.byType.map((r: any) => (
                    <tr key={r.name}>
                      <th>
                        <button
                          className="text-button"
                          onClick={() => setType(type === r.name ? "" : r.name)}
                        >
                          {r.name}
                        </button>
                      </th>
                      <td>{r.opened}</td>
                      <td>{r.finalized}</td>
                      <td>{number(r.average)}</td>
                      <td>{number(r.median)}</td>
                      <td>
                        {r.withDeadline
                          ? `${r.onTime}/${r.withDeadline} (${number((r.onTime / r.withDeadline) * 100)}%)`
                          : "Sem prazo informado"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <div className="two-columns">
            {[
              ["Por natureza", m.byKind],
              ["Por categoria GLPI", m.byCategory],
            ].map(([title, rows]: any) => (
              <section className="panel" key={title}>
                <h2>{title}</h2>
                {rows.map((r: any) => (
                  <div className="report-row" key={r.name}>
                    <span>
                      {title === "Por categoria GLPI" ? (
                        <button
                          className="text-button"
                          onClick={() =>
                            setCategory(category === r.name ? "" : r.name)
                          }
                        >
                          {r.name}
                        </button>
                      ) : (
                        r.name
                      )}
                    </span>
                    <strong>{r.count} com atividade no período</strong>
                  </div>
                ))}
              </section>
            ))}
          </div>
          {ranking(
            "Abertos há mais tempo",
            m.oldestOpen,
            "Posição atual: até 20 chamados, independentemente da data de abertura no período.",
          )}
          {ranking(
            "Finalizados com maior duração",
            m.slowestFinalized,
            "Até 20 chamados solucionados no período, ou fechados sem data de solução.",
          )}
          <section className="panel">
            <h2>Chamados com atividade no período ({m.rows.length})</h2>
            <p className="muted">
              Abertura, solução ou fechamento dentro do período. O CSV usa os
              mesmos filtros e contém todos os registros.
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>GLPI</th>
                    <th>Organização / tipo</th>
                    <th>Status GLPI</th>
                    <th>Abertura</th>
                    <th>Solução</th>
                    <th>Fechamento</th>
                    <th>Responsável Kedu</th>
                  </tr>
                </thead>
                <tbody>
                  {m.rows.slice(0, shown).map((r: any) => (
                    <tr key={r.glpi_id}>
                      <td>{link(r)}</td>
                      <td>
                        {r.school}
                        <small className="block muted">{r.type}</small>
                      </td>
                      <td>{glpiStatusLabel(r.glpi_status)}</td>
                      <td>{date(r.glpi_created)}</td>
                      <td>{date(r.glpi_solved)}</td>
                      <td>{date(r.glpi_closed)}</td>
                      <td>{r.owner_name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {shown < m.rows.length && (
              <button
                className="secondary"
                onClick={() => setShown(shown + 50)}
              >
                Mostrar mais 50
              </button>
            )}
            {!m.rows.length && (
              <p className="empty-text">
                Nenhum chamado com atividade nesse período.
              </p>
            )}
          </section>
          <section className="panel">
            <h2>Acompanhamento interno no Kedu</h2>
            <p>
              {t.keduCompleted} encerramento(s) no Kedu no período. Encerrar
              aqui não altera o GLPI e não comprova assinatura ou aprovação
              jurídica.
            </p>
            <details>
              <summary>
                Pendências documentais em chamados com atividade no período (
                {report.divergences.length})
              </summary>
              <p className="muted">
                Posição atual da conferência; inclui leitura pendente e
                divergências, sem tratar ambos como erro contratual.
              </p>
              {report.divergences.map((r: any) => (
                <div className="report-row" key={r.id}>
                  <span>
                    {r.school} · {r.status} · {r.count} apontamentos
                  </span>
                  <button className="text-button" onClick={() => open(r.id)}>
                    Abrir demanda
                  </button>
                </div>
              ))}
            </details>
            {!!report.closedPendencies.length && (
              <details>
                <summary>
                  Leituras preservadas em chamados encerrados (
                  {report.closedPendencies.length})
                </summary>
                {report.closedPendencies.map((r: any) => (
                  <div className="report-row" key={r.id}>
                    <span>
                      {r.school} · {r.status}
                    </span>
                    <button className="text-button" onClick={() => open(r.id)}>
                      Abrir
                    </button>
                  </div>
                ))}
              </details>
            )}
          </section>
          <details className="panel">
            <summary>Histórico observado pela integração</summary>
            <PeriodChanges
              open={open}
              range={[from, to]}
              filters={{ owner, type, category, status }}
            />
          </details>
          <details className="panel">
            <summary>Critérios e qualidade dos dados</summary>
            <p>
              Fonte: chamados importados do GLPI, respeitando o acesso do
              perfil. As datas do GLPI são interpretadas em Brasília. Cada
              chamado conta uma vez em cada evento. Finalizados únicos usam a
              data de solução; na ausência dela, a de fechamento. Não se somam
              as duas etapas.
            </p>
            <p>
              {m.missingDates} chamado(s) sem data de abertura e{" "}
              {m.missingConclusionDates} encerrado(s) sem data de conclusão.
              Dados ausentes não são substituídos pela data de importação.
              Chamados reabertos são abertos no retrato atual; o histórico de
              múltiplas soluções depende das versões disponíveis. Responsável no
              Kedu não equivale a técnico atribuído no GLPI; esse dado ainda não
              é importado.
            </p>
            <p>
              O saldo é entradas menos finalizados no intervalo; não é o estoque
              histórico de pendências. “Sem erros” significa conferência dos
              campos disponíveis, não aprovação jurídica.
            </p>
          </details>
        </>
      )}
    </div>
  );
}
