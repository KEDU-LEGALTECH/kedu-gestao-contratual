import { createCanvas } from "@napi-rs/canvas";
/** Synthetic background and faint text; no customer document enters tests. */
export function backgroundReadingImage(text=false,highContrast=false){
 const canvas=createCanvas(252,252),ctx=canvas.getContext('2d');
 ctx.fillStyle='#f5f7fb';ctx.fillRect(0,0,252,252);
 ctx.fillStyle=highContrast?'#000':'#e6e7e9';ctx.fillRect(34,0,1,252);
 ctx.fillStyle='#fff';ctx.fillRect(0,0,34,252);
 if(text){ctx.fillStyle='#e6e7e9';ctx.font='18px Arial';ctx.fillText('CNPJ: 11.444.777/0001-61',4,100);}
 return canvas;
}
export async function multiframeReadingImage(){
 const {default:sharp}=await import('sharp');
 const first=await sharp(backgroundReadingImage().toBuffer('image/png')).removeAlpha().raw().toBuffer();
 const second=await sharp(readingImage().toBuffer('image/png')).resize(252,252).removeAlpha().raw().toBuffer();
 return sharp(Buffer.concat([first,second]),{raw:{width:252,height:504,channels:3,pageHeight:252}}).gif({delay:[100,100],loop:0}).toBuffer();
}
export function faintBarcodeReadingImage(){
 const canvas=createCanvas(252,252),ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,252,252);
 ctx.fillStyle='#eee';for(let x=0;x<252;x+=12)ctx.fillRect(x,0,6,252);
 return canvas;
}
export function readingImage(blank=false) {
 const c=createCanvas(1500,400),x=c.getContext("2d");x.fillStyle="white";x.fillRect(0,0,1500,400);
 if(!blank){x.fillStyle="black";x.font="40px Arial";x.fillText("CNPJ: 11.444.777/0001-61",40,80);x.fillText("Taxa de remuneracao: 11,84%",40,160);}
 return c;
}
export function readingPdf(scan=false, pageCount=1, genericCover=false, blankLast=false, pageSize:[number,number]=[600,800]) {
 const stream=(value:Buffer)=>Buffer.concat([Buffer.from(`<< /Length ${value.length} >>\nstream\n`),value,Buffer.from("\nendstream")]);
 const body="BT /F1 16 Tf 50 700 Td (CONTRATO DE PRESTACAO DE SERVICOS) Tj 0 -30 Td (CNPJ: 11.444.777/0001-61) Tj 0 -30 Td (Taxa de remuneracao: 11,84%) Tj ET";
 const content=Buffer.from(scan?"q 600 0 0 160 0 500 cm /Im1 Do Q":genericCover?"BT /F1 16 Tf 50 700 Td (Documento recebido para avaliacao interna.) Tj 0 -30 Td (A identificacao do conteudo depende das paginas seguintes.) Tj ET":"BT /F1 16 Tf 50 700 Td (CNPJ: 11.444.777/0001-61) Tj 0 -30 Td (Taxa de remuneracao: 11,84%) Tj ET");
 const objects=[Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageSize[0]} ${pageSize[1]}] /Resources ${scan?"<< /XObject << /Im1 5 0 R >> >>":"<< /Font << /F1 5 0 R >> >>"} /Contents 4 0 R >>`),stream(content)];
 if(scan){const jpeg=readingImage().toBuffer("image/jpeg");objects.push(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 1500 /Height 400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),jpeg,Buffer.from("\nendstream")]));}
 else objects.push(Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"));
 if(pageCount>1){
  const pages=[3];
  for(let i=1;i<pageCount;i++){
   pages.push(objects.length+1);
   if(blankLast&&i===pageCount-1){const contentId=objects.length+2;objects.push(Buffer.from(objects[2].toString().replace('/Contents 4 0 R',`/Contents ${contentId} 0 R`)),stream(Buffer.alloc(0)));}
   else if(genericCover){const contentId=objects.length+2;objects.push(Buffer.from(objects[2].toString().replace('/Contents 4 0 R',`/Contents ${contentId} 0 R`)),stream(Buffer.from(body)));}
   else objects.push(objects[2]);
  }
  objects[1]=Buffer.from(`<< /Type /Pages /Kids [${pages.map(page=>page+" 0 R").join(" ")}] /Count ${pages.length} >>`);
 }
 const parts=[Buffer.from("%PDF-1.4\n")],offsets=[0];let position=parts[0].length;
 objects.forEach((o,i)=>{offsets.push(position);const part=Buffer.concat([Buffer.from(`${i+1} 0 obj\n`),o,Buffer.from("\nendobj\n")]);parts.push(part);position+=part.length;});
 parts.push(Buffer.from(`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.slice(1).map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${position}\n%%EOF`));
 return Buffer.concat(parts);
}
/** Scanned first page, digital second page: OCR must not hide the latter. */
export function mixedReadingPdf() {
 const jpeg=readingImage().toBuffer('image/jpeg');
 const stream=(value:Buffer)=>Buffer.concat([Buffer.from(`<< /Length ${value.length} >>\nstream\n`),value,Buffer.from('\nendstream')]);
 const objects=[Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),Buffer.from('<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>'),Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>'),stream(Buffer.from('q 600 0 0 160 0 500 cm /Im1 Do Q')),Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 1500 /Height 400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),jpeg,Buffer.from('\nendstream')]),Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 8 0 R >> >> /Contents 7 0 R >>'),stream(Buffer.from('BT /F1 16 Tf 50 700 Td (CNPJ: 00.817.900/0001-26) Tj 0 -30 Td (Valor contratual: 2000,00) Tj ET')),Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')];
 const parts=[Buffer.from('%PDF-1.4\n')],offsets=[0];let position=parts[0].length;
 objects.forEach((o,i)=>{offsets.push(position);const part=Buffer.concat([Buffer.from(`${i+1} 0 obj\n`),o,Buffer.from('\nendobj\n')]);parts.push(part);position+=part.length;});
 parts.push(Buffer.from(`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${position}\n%%EOF`));
 return Buffer.concat(parts);
}


/** Synthetic evidence and qualification layouts used by the recovery regressions. */
export function savedPageEvidenceFixture(rate='11,84%'){
 return {version:4,text:'Taxa de remuneração: '+rate+'\n\nLEITURA ADICIONAL — PADDLEOCR / OPENCV\nTaxa de remuneração: '+rate,
  fields:{remuneracao:[rate]},method:'OCR de página PDF',ocrEngine:'Tesseract + PaddleOCR',problem:'',needsReview:true,confidence:70};
}
export function qualifiedAddressFixture(){
 return 'CONTRATADA: ESCOLA FICTÍCIA LTDA, inscrita no CNPJ 11.444.777/0001-61, com sede na Loteamento Exemplo, nº 10, Bairro: Centro, na cidade de Maceió - AL, CEP: 57000-000, neste ato representada por sua administradora.';
}
export async function rotatedReadingImage(rotation:90|270){
 const {default:sharp}=await import('sharp');
 return sharp(readingImage().toBuffer('image/png')).rotate(rotation).png().toBuffer();
}

export const abbreviatedAddressFixture=()=>qualifiedAddressFixture().replace('Loteamento Exemplo','R. Exemplo');
