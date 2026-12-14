import {test} from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import {readFileSync} from 'node:fs';
import {sqliteSql} from '../server/sql.js';import {failedPage,orderPendingPages,reusableReading,saveReadingPage,savedReadingPages} from '../server/pdf-page-recovery.js';
import {readingPdf} from './reading-fixtures.js';import {readDocument} from '../server/file-reading-engine.js';
const good={version:4,text:'CNPJ: 11.444.777/0001-61',fields:{cnpj:['11.444.777/0001-61']},problem:'',method:'OCR de página PDF',needsReview:true,confidence:90};
test('página lenta não monopoliza as rodadas seguintes nem vira página concluída',()=>{
 const saved:any={};const complementary=new Set([2,3]);let order=orderPendingPages([1,2,3],complementary,saved);assert.deepEqual(order,[1,2,3]);
 saved[1]=failedPage(undefined,new Error('tempo excedido'));assert.equal(reusableReading(saved[1]),false);order=orderPendingPages([1,2,3],complementary,saved);assert.deepEqual(order,[2,3,1]);
 saved[2]=failedPage(undefined,new Error('tempo excedido'));assert.deepEqual(orderPendingPages([1,2,3],complementary,saved),[3,1,2]);
 saved[1]=failedPage(saved[1],new Error('tempo excedido'));assert.equal(saved[1].pageAttempt.attempts,2);
 assert.equal(reusableReading({...good,incomplete:false,pendingPages:[2],pages:2}),false);
});
test('cache durável troca tentativa por sucesso e nunca troca página boa por falha',async()=>{
 const db=new DatabaseSync(':memory:');try{db.exec(readFileSync('migrations/020.sql','utf8'));const sql=sqliteSql(db);
 await saveReadingPage(sql,'hash','reader',1,failedPage(undefined,new Error('tempo')));let rows=await sql.all('SELECT * FROM reading_pages');assert.equal(JSON.parse(rows[0].reading).incomplete,true);
 await saveReadingPage(sql,'hash','reader',1,good);await saveReadingPage(sql,'hash','reader',1,failedPage(undefined,new Error('tempo')));rows=await sql.all('SELECT * FROM reading_pages');assert.deepEqual(JSON.parse(rows[0].reading),good);
 await saveReadingPage(sql,'hash','reader',2,{...good,incomplete:false,pendingPages:[1]});assert.equal((await sql.all('SELECT * FROM reading_pages')).length,1);
 const old=[{page:1,reader_fingerprint:'old',reading:JSON.stringify(good)},{page:1,reader_fingerprint:'new',reading:JSON.stringify(failedPage(undefined,'timeout'))},{page:2,reader_fingerprint:'old',reading:JSON.stringify({...good,version:3})}];
 const selected=savedReadingPages(old,'new',4);assert.deepEqual(selected[1],good);assert.equal(selected[2],undefined);
 }finally{db.close();}
});
test('PDF sintético retoma página falha e reutiliza a página boa sem modificar o original',async()=>{
 const bytes=readingPdf(true,2),original=Buffer.from(bytes),writes:number[]=[];
 const result=await readDocument(bytes,'contrato.pdf',undefined,false,{savedPages:{1:failedPage(undefined,'timeout'),2:good} as any,savePage:(page)=>writes.push(page)});
 assert.deepEqual(result.completedPages,[1,2]);assert.deepEqual(result.pendingPages,[]);assert.equal(result.incomplete,false);assert.deepEqual(writes,[1]);assert.deepEqual(bytes,original);assert.ok(result.fields.cnpj.includes('11.444.777/0001-61'));
});

test('página integralmente branca completa a cobertura sem fabricar texto ou campos',async()=>{
 const bytes=readingPdf(false,2,false,true),original=Buffer.from(bytes),saved:any={};
 const reading=await readDocument(bytes,'contrato.pdf',undefined,false,{savePage:(page,r)=>saved[page]=r});
 assert.deepEqual(reading.completedPages,[1,2]);assert.deepEqual(reading.pendingPages,[]);assert.equal(reading.incomplete,false);
 assert.equal(saved[2].text,'');assert.deepEqual(saved[2].fields,{});assert.equal(reusableReading(saved[2]),true);
 assert.match(saved[2].method,/renderização integral/);assert.deepEqual(bytes,original);
});

test('histórico de tempo limite atravessa mudanças de agendamento sem virar evidência',()=>{
 const failure=failedPage(undefined,'timeout');const saved=savedReadingPages([{page:12,reader_fingerprint:'anterior',reading:JSON.stringify(failure)}],'novo',4);
 assert.equal(saved[12].pageAttempt.reason,'timeout');assert.equal(reusableReading(saved[12]),false);
 assert.equal(savedReadingPages([{page:12,reader_fingerprint:'anterior',reading:JSON.stringify({...failure,version:3})}],'novo',4)[12],undefined);
});

test('página branca A4 fracionária retoma sem depender de desvio numérico exatamente zero',async()=>{
 const saved:any={};const reading=await readDocument(readingPdf(false,2,false,true,[595.28,841.89]),'contrato.pdf',undefined,false,{savedPages:{2:failedPage(undefined,'inconclusive')} as any,savePage:(page,r)=>saved[page]=r});
 assert.deepEqual(reading.completedPages,[1,2]);assert.deepEqual(reading.pendingPages,[]);assert.equal(reading.incomplete,false);assert.equal(saved[2].text,'');assert.deepEqual(saved[2].fields,{});
});
