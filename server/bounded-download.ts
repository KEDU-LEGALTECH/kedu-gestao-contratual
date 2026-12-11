/** Stop before buffering an oversized object, including chunked responses. */
export async function boundedDownload(
  response: Response,
  limit: number,
): Promise<Buffer> {
  const oversized = () =>
    Object.assign(Error("O arquivo ultrapassa o limite permitido."), {
      status: 413,
    });
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw oversized();
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw oversized();
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, total);
  } finally {
    reader.releaseLock();
  }
}
