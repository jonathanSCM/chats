import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createCrmMcpServer } from "./crm";

/** Cada petición usa una instancia independiente del servidor MCP, con las organizaciones autorizadas para ella. */
export async function serveCrmMcp(allowedOrganizationIds: string[], req: Request): Promise<Response> {
  const server = createCrmMcpServer(allowedOrganizationIds);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(req);
    const body = await response.arrayBuffer();
    return new Response(body.byteLength ? body : null, { status: response.status, headers: response.headers });
  } finally {
    await server.close();
  }
}
