import {test} from 'node:test';import assert from 'node:assert/strict';
import {bankFields} from '../server/bank-reading.js';import {extractQualifiedParties} from '../server/qualification-reading.js';
import {scopePartyReading} from '../server/contract-parties.js';import {verifiedFieldEvidence} from '../server/verified-field-evidence.js';
import {targetedReadingTargets,mergeTargetedReading} from '../server/targeted-reading.js';import {readNativePdfPage,nativePageMethod} from '../server/native-pdf-page.js';
import {readingPdf,mixedReadingPdf} from './reading-fixtures.js';

test('bloco bancário reconhece AG e CC, sem alterar dígitos nem adotar uma chave PIX como conta',()=>{
 const f=bankFields('BANCO: 077 - Banco Inter\nAG: 0001-0 // CC: 12.345-6\nTITULARIDADE: ESCOLA FICTÍCIA LTDA\nCNPJ/CPF: 11.444.777/0001-61\nPIX: chave-ficticia@example.com');
 assert.deepEqual(f.banco,['077 - Banco Inter']);assert.deepEqual(f.agencia,['0001-0']);assert.deepEqual(f.conta,['12.345-6']);assert.deepEqual(f.titularConta,['ESCOLA FICTÍCIA LTDA']);assert.deepEqual(f.documentoTitular,['11.444.777/0001-61']);
 assert.equal(bankFields('BANCO: Inter\nPIX: 123456789').conta,undefined);
});

test('cidade e estado por extenso ficam vinculados à sede da parte, não à residência do representante',()=>{
 const prefix='CONTRATADA: ESCOLA FICTÍCIA LTDA, inscrita no CNPJ 11.444.777/0001-61, com sede na Rua Exemplo, 10, Bairro Centro, na cidade de Madre de Deus - Bahia, CEP: 42600-000, neste ato representada por sua administradora, residente em Fortaleza/CE.';
 const p=extractQualifiedParties(prefix)[0];assert.deepEqual(p.fields.cidade,['Madre de Deus']);assert.deepEqual(p.fields.estado,['BA']);
 const uf=extractQualifiedParties(prefix.replace('Madre de Deus - Bahia','Maceió - AL'))[0];assert.deepEqual(uf.fields.cidade,['Maceió']);assert.deepEqual(uf.fields.estado,['AL']);
 assert.equal(extractQualifiedParties(prefix.replace('11.444.777/0001-61','11.444.777/0001-62')).length,0,'a extração cadastral continua exigindo CNPJ válido');
});

test('reconhecer só Kedu não apaga campos rotulados da escola nem seleciona Kedu como escola',()=>{
 const reading={text:'CONTRATO DE PRESTAÇÃO DE SERVIÇOS\nRazão social: Escola Fictícia LTDA\nCNPJ: 11.444.777/0001-61\nCláusula 1 - Serviços.\nKEDU SERVIÇOS E SOLUÇÕES EDUCACIONAIS LTDA, inscrita no CNPJ sob o nº 45.543.580/0001-45, com sede na Rua Exemplo, 10.',fields:{cnpj:['11.444.777/0001-61'],razaoSocial:['Escola Fictícia LTDA']}};
 const scoped=scopePartyReading(reading,'11.444.777/0001-61','Escola Fictícia LTDA');assert.deepEqual(scoped.reading.fields,reading.fields);
 const two={...reading,fields:{...reading.fields,cnpj:['11.444.777/0001-61','00.817.900/0001-26']}};
 assert.deepEqual(scopePartyReading(two,'11.444.777/0001-61').reading.fields.cnpj,two.fields.cnpj,'referência não escolhe uma empresa entre observações conflitantes');
});

test('releitura de taxa aproveita consenso independente em região, sem aprovar um passe único ou divergente',()=>{
 const text='Taxa de remuneração: 11,84%\n\nLEITURA ADICIONAL — PADDLEOCR / OPENCV\nTaxa de remuneração: 11,84%';
 const targeted={page:3,fields:['remuneracao'],text,method:'OCR de região',verifiedFields:['remuneracao'],confidence:70};
 const reading={text:'Contrato',pages:4,method:'PDF com OCR',fieldOrigins:{remuneracao:[{value:'11,84%',page:3,excerpt:'Taxa de remuneração: 11,84%'}]},targetedReadings:[targeted]};
 assert.equal(verifiedFieldEvidence(reading,'remuneracao','11,84%','document'),true);
 assert.equal(verifiedFieldEvidence({...reading,targetedReadings:[{...targeted,text:text.split('\n\n')[0]}]},'remuneracao','11,84%','document'),false);
 assert.equal(verifiedFieldEvidence({...reading,targetedReadings:[{...targeted,text:text.replace(/11,84%$/,'12,84%')}]},'remuneracao','11,84%','document'),false);
 assert.equal(verifiedFieldEvidence(reading,'remuneracao','11,84%','bank'),false);
});

test('recuperação localiza rótulo na página registrada de outro campo e percorre legado sem origem de forma limitada',()=>{
 const reading={text:'CONTRATO',fields:{conta:['12345-6']},pages:8,method:'PDF com OCR',fieldOrigins:{conta:[{value:'12345-6',page:2,excerpt:'BANCO: Inter\nAG: 0001\nCC: 12345-6'}]}};
 assert.deepEqual(targetedReadingTargets('Contrato.pdf',reading,[{field:'banco',status:'missing',source:'Contrato.pdf'}]).map(t=>t.page),[2]);
 const legacy={text:'CONTRATO\nCNPJ: 11.444.777/0001-61',fields:{cnpj:['11.444.777/0001-61']},pages:3};
 assert.deepEqual(targetedReadingTargets('Contrato.pdf',legacy,[{field:'cnpj',status:'review',reviewReason:{code:'missing_provenance'}}]).map(t=>t.page),[1,2,3]);
 assert.deepEqual(targetedReadingTargets('Contrato.pdf',legacy,[{field:'cnpj',status:'ambiguous'}]),[]);
});

test('camada digital da página recupera campos e origem sem OCR e mantém conflito anterior',async()=>{
 // Allow cold module loading under the parallel suite; production keeps its
 // five-second page budget and already falls back when that budget expires.
 const bytes=readingPdf(false,2),copy=Buffer.from(bytes);const page=await readNativePdfPage(bytes,2,Date.now()+20000);
 assert.ok(page?.nativeText);assert.equal(page.method,nativePageMethod);assert.deepEqual(page.fields.cnpj,['11.444.777/0001-61']);assert.deepEqual(bytes,copy);
 assert.equal(await readNativePdfPage(bytes,3),null);assert.equal(await readNativePdfPage(mixedReadingPdf(),1),null,'página só de imagem fica para OCR');
 assert.equal(await readNativePdfPage(bytes,2,Date.now()-1),null,'um prazo já vencido não inicia a leitura');
 const old={text:'texto preservado',fields:{cnpj:['11.444.777/0001-61','00.817.900/0001-26']},needsReview:true,method:'PDF com OCR',pages:2};
 const merged=mergeTargetedReading(old,page,{page:2,fields:['cnpj'],signature:'fixture'});
 assert.deepEqual(merged.fields.cnpj,old.fields.cnpj);assert.deepEqual(merged.digitalFields.cnpj,['11.444.777/0001-61']);assert.equal(merged.digitalFieldOrigins.cnpj[0].page,2);assert.equal(merged.text,old.text);
});
