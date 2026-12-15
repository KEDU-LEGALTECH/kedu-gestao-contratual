import React, { useEffect, useState } from "react";
import { FileText, ExternalLink, TriangleAlert } from "lucide-react";
import { documentConflicts } from "../shared/responsibility";
import { TemplateViewer } from "./TemplateViewer";
import "./official-templates.css";
type Props = {
  data: any;
  can: (p: string) => boolean;
  action: (fn: () => Promise<any>, message?: string) => Promise<void>;
  api: (path: string, body?: any, method?: string) => Promise<any>;
  busy: boolean;
};
/** Official Canva adaptations: provenance, homologation by the legal team and open conflicts. */
export function OfficialTemplates({ data, can, action, api, busy }: Props) {
  const [items, setItems] = useState<any[]>([]),
    [target, setTarget] = useState(""),
    [reference, setReference] = useState(""),
    [attested, setAttested] = useState(false),
    [error, setError] = useState("");
  const [search,setSearch]=useState(""),[readiness,setReadiness]=useState("");
  const [reviewPreviews,setReviewPreviews]=useState<Record<string,string>>({});
  const selected=items.find(t=>t.version_id===target);
  useEffect(() => {
    let active=true;
    setError("");
    api("/templates/official")
      .then((items)=>{if(active){setItems(items);setError("");}})
      .catch((e) => {if(active)setError(e.message);});
    return ()=>{active=false;};
  }, [data]);
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Modelos oficiais adaptados do Canva</h2>
        <span className="counter">{items.length}</span>
      </div>
      <div className="filter-row official-template-filters"><label>Buscar modelo<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Nome, tipo ou modalidade"/></label><label>Disponibilidade<select value={readiness} onChange={e=>setReadiness(e.target.value)}><option value="">Todas as versões</option><option value="ready">Homologadas e ativas</option><option value="pending">Aguardando homologação</option><option value="inactive">Inativas</option></select></label></div>
      <p className="muted">{items.filter(t=>t.homologated_at&&!t.inactive).length} versão(ões) homologada(s) e ativa(s) · {items.filter(t=>!t.homologated_at&&!t.inactive).length} pendente(s). “Oficial” indica a fonte, não a aprovação desta versão.</p>
      <details><summary>Como usar e homologar os modelos</summary><p className="muted">
        Baixe o DOCX editável para abrir no Word ou importar no Google Docs (Arquivo → Abrir → Fazer upload). Os arquivos contêm campos de preenchimento; depois de editar no Docs, baixe em Microsoft Word (.docx) e envie a nova versão para conferência.
      </p>
      <p className="muted">
        Os modelos do Canva prevalecem. Estas versões trocam caixas posicionadas por parágrafos e tabelas para que o
        sistema preencha e confira cada campo; o texto é copiado da fonte e verificado palavra por palavra. Antes de
        gerar minutas para assinatura, o Jurídico precisa conferir uma prévia e homologar a versão exata.
      </p>
      <p className="muted">Se o modelo já foi aprovado, registre a referência dessa aprovação na versão correspondente. Prepare a prévia aqui, sem criar uma demanda nem usar dados reais, confira o arquivo e informe a ata, parecer ou chamado que identifica a decisão do responsável. A aprovação do arquivo original do Canva não se transfere automaticamente a uma adaptação diferente.</p>
      </details>
      {error && <p className="inline-warning">{error}</p>}
      {items.filter(t=>(!search||[t.name,t.document_type,t.subtype,t.modality].join(" ").toLocaleLowerCase("pt-BR").includes(search.toLocaleLowerCase("pt-BR")))&&(!readiness||(readiness==="ready"?t.homologated_at&&!t.inactive:readiness==="pending"?!t.homologated_at&&!t.inactive:t.inactive))).map((t) => (
        <div className="template-row" key={t.version_id}>
          <span className="file-icon">
            <FileText />
          </span>
          <div>
            <strong>{t.name}</strong>
            <small>
              {t.document_type}
              {t.subtype ? " • " + t.subtype : ""}
              {t.modality ? " • " + t.modality : ""} • Versão {t.version} • {t.previews} prévia(s) •{" "}
              {t.homologated_at
                ? `Homologado por ${t.homologated_by}: ${t.homologation_reference}`
                : "Pendente de homologação"}
            </small>
            <small className="template-hash">SHA-256 desta versão: <code>{t.template_hash}</code></small>
            {t.source_url?.startsWith("https://") && (
              <a href={t.source_url} target="_blank" rel="noreferrer noopener">
                Fonte no Canva <ExternalLink size={12} aria-hidden="true" />
              </a>
            )}
          </div>
          <span className={"badge " + (t.homologated_at ? "ok" : t.inactive ? "" : "warn")}>
            {t.inactive ? "Inativo" : t.homologated_at ? "Homologado" : "Pendente"}
          </span>
          {can("files") && <a className="secondary" href={`/api/templates/${t.version_id}/editable`}>Baixar DOCX editável</a>}
          {can("files") && <TemplateViewer id={t.version_id} api={api}/>}
          {can("legal") && !t.homologated_at && !t.inactive && (
            <>
            <button className="secondary" disabled={busy} onClick={()=>action(async()=>{const result=await api('/templates/'+t.version_id+'/review-preview',{});setReviewPreviews(previous=>({...previous,[t.version_id]:result.download}));},'Prévia de homologação preparada, sem dados de demanda. Baixe e confira o arquivo antes de registrar a aprovação.')}>Preparar prévia para homologação</button>
            {(reviewPreviews[t.version_id]||t.review_preview)&&<a className="secondary" href={reviewPreviews[t.version_id]||`/api/templates/${t.version_id}/review-preview/download`}>Baixar prévia — não assinar</a>}
            <button className="secondary" onClick={() => {setTarget(target === t.version_id ? "" : t.version_id);setReference('');setAttested(false);}}>
              Registrar aprovação
            </button>
            </>
          )}
        </div>
      ))}
      {selected && (
        <form
          className="homologation"
          onSubmit={(e) => {
            e.preventDefault();
            let saved=false;
            action(
              async () => {await api("/templates/" + target + "/homologate", { reference, attested,expected_hash:selected.template_hash });saved=true;},
              "Versão homologada. A homologação vale apenas para este arquivo e não pode ser desfeita.",
            ).then(() => {if(saved){setTarget("");setReference('');setAttested(false);}});
          }}
        >
          <h3>Homologação jurídica</h3>
          <p><strong>{selected.name} · Versão {selected.version}</strong></p>
          <p className="template-hash">SHA-256: <code>{selected.template_hash}</code></p>
          {!selected.previews&&!selected.review_preview&&!reviewPreviews[selected.version_id]&&<p className="inline-warning">Prepare e baixe a prévia desta versão antes de registrar sua aprovação. Não é necessário criar uma demanda.</p>}
          <label>
            Referência da homologação (ata, parecer, chamado)
            <input value={reference} onChange={(e) => setReference(e.target.value)} minLength={10} required />
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={attested} onChange={(e) => setAttested(e.target.checked)} />
            Confirmo que o responsável jurídico conferiu esta versão e sua prévia (cláusulas, campos, ordem e layout), e que a aprovação identificada na referência abrange exatamente este arquivo.
          </label>
          <button className="primary" disabled={busy || !attested || reference.trim().length<10 || !(selected.previews||selected.review_preview||reviewPreviews[selected.version_id])}>
            Registrar homologação
          </button>
        </form>
      )}
      <details><summary>Pontos para validação da equipe</summary><h3>
        <TriangleAlert size={16} aria-hidden="true" /> Pontos para validação da equipe
      </h3>
      <ul className="pending-list">
        {documentConflicts.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul></details>
    </section>
  );
}
