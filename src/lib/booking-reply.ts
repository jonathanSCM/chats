/** Qué quiso decir el lead cuando se le pidió su correo para la invitación. */
export type EmailReply =
  | { kind: "email"; email: string }
  | { kind: "malformed" } // intentó dar un correo, pero está mal escrito
  | { kind: "change" } // quiere otro horario o no quiere la reunión así
  | { kind: "skip" }; // cualquier otra cosa: se agenda sin correo

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/i;
const CHANGE_RE =
  /\b(otro|otra)\s+(horario|hora|d[ií]a|fecha|momento)\b|\b(cambiar|cambia|c[aá]mbialo|reprogramar|reagendar)\b|\b(cancel\w*|anul\w*)\b|\bno\s+(puedo|podr[eé])\b/i;

export function classifyEmailReply(text: string): EmailReply {
  const clean = text.trim();
  const email = EMAIL_RE.exec(clean)?.[0];
  if (CHANGE_RE.test(clean)) return { kind: "change" };
  if (email) return { kind: "email", email: email.toLowerCase() };
  if (clean.includes("@") || /\b(gmail|hotmail|outlook|yahoo)\s*(\.|punto)\s*com\b/i.test(clean)) return { kind: "malformed" };
  return { kind: "skip" };
}
