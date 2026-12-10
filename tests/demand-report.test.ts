import { test } from "node:test";
import assert from "node:assert/strict";
import { demandReport, demandArea } from "../shared/demand-report.js";

test("aviso bancário aparece separado e preserva a situação do contrato", () => {
  const report = demandReport({ status: "Sem erros", comparisons: [{field:"agencia",status:"matches",found:"0001",expected:"0001",source:"Contrato.docx"}],
    supportWarnings: [{field:"agencia",label:"Agência",found:"0002",expected:"0001",source:"Comprovante.png",message:"Confira o comprovante: agência 0002, diferente do GLPI (0001)."}] })!;
  assert.equal(report.situation,"Sem erros");
  assert.deepEqual(report.items.map(i=>[i.kind,i.title,i.source]),[["aviso","Comprovante bancário: Agência","Comprovante.png"]]);
  assert.match(report.items[0].detail,/0002/);
  assert.match(report.next,/avisos dos comprovantes/);
});

test("relatório de demanda com erro lista o campo, o valor do contrato e o do GLPI", () => {
  const report = demandReport({ status: "Aguardando correção", issues: [], comparisons: [
    { field: "remuneracao", label: "Taxa de remuneração", status: "different", found: "5,00%", expected: "4,58%", source: "Contrato.pdf" },
    { field: "cnpj", label: "CNPJ", status: "matches", found: "1", expected: "1" },
  ] })!;
  assert.equal(report.situation, "Aguardando correção");
  assert.match(report.reason, /^1 campo/);
  assert.deepEqual(report.items.map(i => [i.kind, i.title]), [["erro", "Taxa de remuneração"]]);
  assert.match(report.items[0].detail, /No contrato: 5,00%\. No GLPI: 4,58%\./);
});

test("relatório explica a área de quem ainda não tem contrato e avisa sobre as aprovações", () => {
  const job = { status: "Aguardando análise", comparisons: [], issues: [
    { field: "contractMissing", label: "Aguardando elaboração do contrato", message: "Pedido de elaboração: os anexos são documentos de apoio." },
  ] };
  const report = demandReport(job, { approvalCoverage: "partial" })!;
  assert.equal(report.situation, "Aguardando elaboração do contrato");
  assert.match(report.reason, /Pedido de elaboração/);
  assert.match(report.next, /Elabore o contrato/);
  assert.deepEqual(report.items.map(i => i.kind), ["aviso"]);
  // A missing contract with partial GLPI coverage is shown as an incomplete query, never a drafting request.
  assert.equal(demandArea({ status: "Aguardando análise", issues: [{ field: "contractMissing", label: "Contrato não encontrado" }] }, { approvalCoverage: "partial" }), "Consulta ao GLPI incompleta");
  assert.equal(demandArea(job, { approvalCoverage: "partial" }), "Aguardando elaboração do contrato");
});

test("conferência parcial mostra cada pendência com o motivo e a próxima ação", () => {
  const report = demandReport({ status: "Conferência parcial", comparisons: [
    { field: "conta", label: "Conta", status: "review", readingPending: true, found: "5726984", expected: "572698416-8", reviewReason: { code: "ocr_truncated", message: "A conta lida é o começo da conta pedida." } },
  ], issues: [{ field: "review:f1", label: "Conferência de leitura: foto.jpeg", message: "Confira a leitura da foto.", source: "foto.jpeg" }] })!;
  assert.match(report.reason, /2 item/);
  assert.deepEqual(report.items.map(i => i.title), ["Conta", "Conferência de leitura: foto.jpeg"]);
  assert.match(report.items[0].detail, /começo da conta/);
  assert.equal(demandReport(undefined), undefined);
});

test("relatório de Tipo a confirmar cita cada anexo ainda não identificado e o motivo", () => {
  const report = demandReport({ status: "Aguardando análise", comparisons: [], issues: [{ field: "contractMissing", label: "Tipo a confirmar", message: "Ainda há anexos cujo tipo precisa ser identificado." }],
    files: [{ name: "foto.jpeg", readingScope: "unknown", method: "Identificação inicial" }, { name: "CTT.pdf", readingScope: "unknown", problem: "Setting up fake worker failed" }, { name: "cartao.pdf", readingScope: "support" }] })!;
  assert.deepEqual(report.items.map(i => i.source), ["foto.jpeg", "CTT.pdf"]);
  assert.match(report.items[0].detail, /próximos lotes automáticos de OCR/);
  assert.match(report.items[1].detail, /problema temporário do servidor/);
});

 test('espera automática não é apresentada como confirmação humana e referência ambígua permanece decisão',()=>{
 const job={status:'Conferência parcial',files:[{name:'Contrato.pdf',targetedOcrPending:true,targetedFields:['conta']}],comparisons:[{field:'conta',label:'Conta',status:'review',sourceDocuments:['Contrato.pdf']},{field:'remuneracao',label:'Taxa',status:'ambiguous',expected:'5% ou 7%'}]};
 const r=demandReport(job)!;assert.equal(r.situation,'Leitura automática pendente');assert.match(r.next,/Não é necessário confirmar/);assert.match(r.items[0].action!,/Aguarde/);assert.doesNotMatch(r.items[1].action||'',/Aguarde/);
 const exception=demandReport({...job,files:[]})!;assert.equal(exception.situation,'Conferência parcial');assert.match(exception.next,/exceções/);
 });

 test('campo com conflito e tarefa esgotada não recebem instrução de esperar OCR',()=>{
 const report=demandReport({status:'Conferência parcial',files:[{name:'Contrato.pdf',targetedOcrPending:true,targetedFields:['conta']}],comparisons:[{field:'taxa',status:'review',reviewReason:{code:'conflicting_values'}},{field:'conta',status:'review',sourceDocuments:['Contrato.pdf']}]})!;
 assert.doesNotMatch(report.items[0].action||'',/Aguarde/);assert.match(report.items[1].action||'',/Aguarde/);
 const exhausted=demandReport({status:'Conferência parcial',files:[{name:'Contrato.pdf',awaitingOcr:true,automaticReadingFailed:true}],comparisons:[]})!;assert.equal(exhausted.situation,'Conferência parcial');
 });
