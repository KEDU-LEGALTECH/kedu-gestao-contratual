import type { Sql } from "./sql.js";
import { access, permit } from "../shared/access-policy.js";
export const maximumUpload = 20 * 1024 * 1024;
const failure = (message: string, status = 400) =>
  Object.assign(Error(message), { status });
export async function authorizeUpload(db: Sql, user: any, purpose: string) {
  if (purpose === "/templates") {
    permit(user, "settings");
    return 5 * 1024 * 1024;
  }
  const match =
    /^\/demands\/([^/]+)\/(upload|signature|evidence|matrices|attachment-checks|processing\/correct)$/.exec(
      purpose,
    );
  if (!match) throw failure("Destino de envio inválido.");
  permit(user, "files");
  if (match[2] === "matrices") {
    permit(user, "risk");
    permit(user, "bank");
  } else {
    permit(user, "write");
    if (["attachment-checks", "processing/correct"].includes(match[2]))
      permit(user, "bank");
    if (match[2] === "attachment-checks") permit(user, "review");
  }
  const demand = await db.one("SELECT * FROM demands WHERE id=?", match[1]);
  if (!demand) throw failure("Demanda não encontrada.", 404);
  access(user, demand);
  return ["matrices", "evidence"].includes(match[2])
    ? 8 * 1024 * 1024
    : ["upload", "attachment-checks"].includes(match[2])
      ? 5 * 1024 * 1024
      : maximumUpload;
}
export async function reserveUpload(
  db: Sql,
  user: any,
  id: string,
  purpose: string,
  size: number,
  at = Date.now(),
) {
  const limit = await authorizeUpload(db, user, purpose);
  if (!Number.isInteger(size) || size < 1 || size > limit)
    throw failure(
      "O arquivo ultrapassa o limite permitido para este envio.",
      413,
    );
  await db.transaction(async () => {
    // Same lock for every reservation by this user, even on different serverless instances.
    if (db.dialect === "postgres")
      await db.one(
        "SELECT pg_advisory_xact_lock(hashtext(?)::bigint)",
        "kedu-upload:" + user.id,
      );
    await db.run(
      "DELETE FROM upload_reservations WHERE created<?",
      at - 86400000,
    );
    const quota = await db.one(
      "SELECT COUNT(*) AS n,COALESCE(SUM(bytes_size),0) AS bytes FROM upload_reservations WHERE user_id=? AND created>?",
      user.id,
      at - 3600000,
    );
    if (
      Number(quota.n) >= 20 ||
      (Number(quota.n) + 1) * maximumUpload > 200 * 1024 * 1024
    )
      throw failure(
        "Limite de envios por hora atingido. Aguarde antes de enviar outros arquivos.",
        429,
      );
    await db.run(
      "INSERT INTO upload_reservations(id,user_id,purpose,bytes_size,created) VALUES(?,?,?,?,?)",
      id,
      user.id,
      purpose,
      size,
      at,
    );
  });
}
export async function claimUpload(
  db: Sql,
  user: any,
  id: string,
  purpose: string,
  at = Date.now(),
) {
  await authorizeUpload(db, user, purpose);
  const reservation = await db.one(
    "UPDATE upload_reservations SET consumed=1 WHERE id=? AND user_id=? AND purpose=? AND consumed=0 AND created>? RETURNING bytes_size",
    id,
    user.id,
    purpose,
    at - 30 * 60000,
  );
  if (!reservation)
    throw failure(
      "Envio expirado ou já utilizado. Selecione o arquivo novamente.",
      409,
    );
  return Number(reservation.bytes_size);
}
