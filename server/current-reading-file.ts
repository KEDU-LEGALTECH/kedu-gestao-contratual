/** The newest local correction belongs to the current ticket, and supersedes its original reading.
 * Keep queue selection and the read-only worker preflight aligned with filesFor(). */
export function currentReadingFileSql(file='f',hash='j.ticket_hash',rowId='rowid') {
 const belongs=(alias:string)=>`(${alias}.ticket_hash=${hash} OR substr(${alias}.ticket_hash,1,length(${hash})+12)=${hash} || ':correction:')`;
 return `${belongs(file)} AND NOT EXISTS(SELECT 1 FROM processing_files newer WHERE newer.demand_id=${file}.demand_id AND newer.document_id=${file}.document_id AND ${belongs('newer')} AND newer.${rowId}>${file}.${rowId})`;
}
