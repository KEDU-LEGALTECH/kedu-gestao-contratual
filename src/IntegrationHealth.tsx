import { useEffect, useState } from "react";
export function IntegrationHealth({
  api,
}: {
  api: (path: string) => Promise<any>;
}) {
  const [data, setData] = useState<any>(null),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true,
      inFlight = false;
    async function refresh() {
      if (inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const b = await api("/operations/health");
        if (active) {
          setData(b);
          setError("");
        }
      } catch (e: any) {
        if (active) setError(e.message);
      } finally {
        inFlight = false;
      }
    }
    void refresh();
    const timer = setInterval(refresh, 60000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api]);
  const date = (s: string) =>
    s
      ? new Date(s).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })
      : "Ainda não registrado";
  return (
    <section className="panel">
      <h2>Saúde da operação</h2>
      {error && (
        <p role="alert" className="inline-warning">
          Não foi possível atualizar a verificação: {error}
        </p>
      )}
      {!data && !error && <p>Conferindo integrações…</p>}
      {data && (
        <dl className="operations-health">
          <div>
            <dt>Leitor OCR · último avanço</dt>
            <dd>
              {date(data.ocr?.lastProgressAt)}
              <small className="block muted">
                O horário indica progresso confirmado; sincronização de chamados
                é outra operação.
              </small>
            </dd>
          </div>
          <div>
            <dt>Acionamento de reserva</dt>
            <dd>
              {data.dispatchReady ? "Configurado" : "Pendente de configuração"}
              <small className="block muted">
                Última verificação:{" "}
                {data.dispatch?.state || "sem execução registrada"}
              </small>
            </dd>
          </div>
          <div>
            <dt>Backup completo com restauração verificada</dt>
            <dd className={data.backupStale ? "urgent" : ""}>
              {data.backup
                ? date(data.backup.at)
                : "Ainda sem comprovação registrada"}
              {data.backupStale && (
                <small className="block">
                  Verifique a última execução do backup no GitHub. Prazo
                  esperado: até 36 horas.
                </small>
              )}
              {data.backup?.runUrl && (
                <a
                  href={data.backup.runUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Consultar execução
                </a>
              )}
            </dd>
          </div>
        </dl>
      )}
    </section>
  );
}
