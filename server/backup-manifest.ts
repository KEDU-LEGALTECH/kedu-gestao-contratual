import { createHash } from "node:crypto";
export type BackupObject = { path: string; sha256: string; size: number };
export type BackupManifest = {
  version: 1;
  created: string;
  schema: string;
  bucket: string;
  tables: Record<string, number>;
  objects: BackupObject[];
};
export function objectFromPath(path: string, size: number): BackupObject {
  const m = /^sha256\/([a-f0-9]{2})\/([a-f0-9]{64})$/.exec(path);
  if (
    !m ||
    m[1] !== m[2].slice(0, 2) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 256 * 1024 * 1024
  )
    throw Error("Objeto inválido no inventário do backup.");
  return { path, sha256: m[2], size };
}
export function verifyBackupObject(object: BackupObject, bytes: Uint8Array) {
  objectFromPath(object.path, object.size);
  if (
    bytes.byteLength !== object.size ||
    createHash("sha256").update(bytes).digest("hex") !== object.sha256
  )
    throw Error("Conteúdo do backup não confere com o manifesto.");
}
export function verifyReferences(
  references: { hash: string; size: number }[],
  objects: BackupObject[],
) {
  const known = new Map(objects.map((o) => [o.sha256, o]));
  for (const ref of references)
    if (!known.has(ref.hash) || known.get(ref.hash)!.size !== Number(ref.size))
      throw Error(
        "Anexo referenciado no banco está ausente ou divergente no backup.",
      );
}
