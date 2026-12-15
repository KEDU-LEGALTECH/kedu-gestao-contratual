import sharp from "sharp";
import {prepareImage} from "./image-input.js";
import {createHash} from 'node:crypto';
/** Exact flat-axis test, not an OCR confidence threshold. Every row or column
 * must repeat identical pixels and each colour channel spans at most 32 levels.
 * At most eight non-repeating colour bands exclude even low-contrast barcodes.
 * Faint letters, signatures, barcodes and additional frames stay for the reader. */
export async function backgroundImageReading(bytes:Buffer){
 try{
  const prepared=await prepareImage(bytes),options={limitInputPixels:24000000,failOn:'error' as const};
  const meta=await sharp(prepared,options).metadata();
  if(!meta.width||!meta.height||(meta.pages||1)!==1)return null;
  const {data,info}=await sharp(prepared,options).rotate().flatten({background:'#fff'}).removeAlpha().toColourspace('srgb').raw({depth:'uchar'}).toBuffer({resolveWithObject:true});
  const min=Array(info.channels).fill(255),max=Array(info.channels).fill(0);
  let sameRows=true,sameColumns=true;
  for(let y=0;y<info.height;y++)for(let x=0;x<info.width;x++)for(let c=0;c<info.channels;c++){
   const value=data[(y*info.width+x)*info.channels+c];
   if(value<min[c])min[c]=value;if(value>max[c])max[c]=value;
   if(max[c]-min[c]>32)return null;
   if(value!==data[x*info.channels+c])sameRows=false;
   if(value!==data[y*info.width*info.channels+c])sameColumns=false;
   if(!sameRows&&!sameColumns)return null;
  }
  const bands=new Set<string>();let previous='';
  for(let i=0;i<(sameRows?info.width:info.height);i++){
   const offset=(sameRows?i:i*info.width)*info.channels,color=data.subarray(offset,offset+info.channels).toString('hex');
   if(color===previous)continue;
   if(bands.has(color)||bands.size>=8)return null;
   bands.add(color);previous=color;
  }
  return {version:4,text:'',fields:{},problem:'',method:'Imagem sem conteúdo textual',needsReview:false,incomplete:false,triageOnly:false,awaitingOcr:false,decorative:true,pages:1,
   contentInspection:{kind:'uniform_axis_background',originalHash:createHash('sha256').update(bytes).digest('hex'),width:info.width,height:info.height,frames:1},
   warnings:['Imagem examinada integralmente: apenas fundo uniforme ou faixas de cor, sem caracteres para leitura. O original foi preservado; esta classificação não confirma campos nem aprova o contrato.']};
 }catch{return null;}
}
/** An image without contrast (background tint, watermark, blank scan) cannot carry text.
 * Measured on real attachments: such images had grayscale deviation below 8, while
 * logos, signatures and printed text stay well above 20. Only then may an unreadable
 * embedded image be left out without marking the document as partially read. */
export async function lacksVisibleContent(bytes:Buffer,maxDeviation=12) {
 try{
  const stats=await sharp(await prepareImage(bytes),{limitInputPixels:24000000}).flatten({background:"#fff"}).grayscale().resize({width:600,withoutEnlargement:true}).stats();
  return stats.channels[0].stdev<maxDeviation;
 }catch{return false;}
}
