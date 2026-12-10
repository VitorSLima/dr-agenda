import { NextRequest, NextResponse } from "next/server";

import { getRequestId, REQUEST_ID_HEADER } from "@/lib/observability/request-id";

// Não importar db/auth aqui: o middleware roda no Edge.
export function middleware(request: NextRequest) {
  const requestId = getRequestId(request.headers);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}

export const config = {
  // Fora do middleware: _next, favicon e arquivos estáticos de public/ (qualquer path com extensão
// de asset), para não gastar invocações na Vercel. Páginas e rotas de API não têm extensão.
matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpe?g|gif|webp|avif|ico|css|js|map|txt|xml|woff2?|ttf|otf)$).*)",
  ],
};
