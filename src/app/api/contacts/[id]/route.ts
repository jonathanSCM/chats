import { updateContactAction } from "@/server/actions/conversation-panel";
import { handleFormPost } from "@/server/http/form-route";

/** Guarda la ficha del cliente desde Chats, sin pasar por la cola de Server Actions. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handleFormPost(req, (formData) => updateContactAction(id, { error: null }, formData));
}
