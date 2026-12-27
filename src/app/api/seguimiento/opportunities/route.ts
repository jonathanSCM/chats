import { createOpportunityAction } from "@/server/actions/crm";
import { handleFormPost } from "@/server/http/form-route";

/** Agrega un cliente a seguimiento desde Chats, sin pasar por la cola de Server Actions. */
export async function POST(req: Request) {
  return handleFormPost(req, (formData) => createOpportunityAction({ error: null }, formData));
}
