export const REQUEST_ID_HEADER = "x-request-id";

const SAFE_ID = /^[\w:.-]{1,128}$/;

/** x-vercel-id (a Vercel já envia), senão um UUID novo. */
export function getRequestId(headers: Headers): string {
  const vercelId = headers.get("x-vercel-id");
  if (vercelId && SAFE_ID.test(vercelId)) return vercelId;
  return crypto.randomUUID();
}
