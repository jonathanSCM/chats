import { describe, expect, it } from "vitest";
import { clientAnsweredMeetingInvitation, isListRecord, listRecord, type BotMessageLite } from "./bot-guards";
import { REMINDER_TEXT, reminderKind, reminderTime } from "./lead-reminder";

const ZONE = "America/Lima"; // UTC-5
const lima = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2027, 0, day, hour + 5, minute));

describe("reminderTime", () => {
  it("a las 20 horas del último mensaje si cae de día", () => {
    expect(reminderTime(lima(5, 15), ZONE)).toEqual(lima(6, 11));
  });

  it("si cae de noche se adelanta a las 19:00 (nunca se atrasa: se cerraría la ventana)", () => {
    expect(reminderTime(lima(5, 10), ZONE)).toEqual(lima(5, 19)); // tocaba 06:00
    expect(reminderTime(lima(5, 2), ZONE)).toEqual(lima(5, 19)); // tocaba 22:00
  });

  it("a cualquier hora: de día, con al menos 5 horas de espera y dentro de las 24", () => {
    for (let minute = 0; minute < 24 * 60; minute += 10) {
      const from = lima(5, 0, minute);
      const at = reminderTime(from, ZONE);
      const wait = (at.getTime() - from.getTime()) / 3_600_000;
      expect(wait).toBeGreaterThan(5);
      expect(wait).toBeLessThanOrEqual(20);
      const hour = (at.getUTCHours() + 19) % 24;
      expect(hour).toBeGreaterThanOrEqual(9);
      expect(hour).toBeLessThan(20);
    }
  });
});

describe("reminderKind", () => {
  const chat = (...rows: [BotMessageLite["role"], string][]): BotMessageLite[] =>
    rows.map(([role, content], i) => ({ role, content, createdAt: lima(5, 15, i) }));
  const kind = (messages: BotMessageLite[], now = lima(6, 11)) => reminderKind(messages, now, ZONE);
  const hello: [BotMessageLite["role"], string] = ["CUSTOMER", "hola"];

  it("elige el texto según lo que quedó pendiente", () => {
    expect(kind(chat(hello, ["BOT", "¿A qué se dedican?"]))).toBe("question");
    expect(kind(chat(hello, ["BOT", "¿Agendamos una reunión?"]))).toBe("invitation");
    expect(kind(chat(hello, ["BOT", listRecord("¿Qué día?", ["lunes"])]))).toBe("schedule");
  });

  it("no escribe si contestó el cliente, atendió una persona o el bot se había despedido", () => {
    expect(kind(chat(hello, ["BOT", "¿A qué se dedican?"], hello))).toBeNull();
    expect(kind(chat(hello, ["BOT", "¿A qué se dedican?"], ["STAFF", "Hola, ¿te ayudo?"]))).toBeNull();
    expect(kind(chat(hello, ["BOT", "Gracias por escribirnos 👍"]))).toBeNull();
    expect(kind([])).toBeNull();
  });

  it("si el aviso se atrasó, no sale fuera de la ventana ni de noche", () => {
    const pending = chat(hello, ["BOT", "¿A qué se dedican?"]);
    expect(kind(pending, lima(6, 14, 45))).toBeNull();
    expect(kind(pending, lima(6, 3))).toBeNull();
  });

  it("un «sí» a la invitación recordada alcanza para mandar los horarios", () => {
    expect(clientAnsweredMeetingInvitation(chat(["BOT", REMINDER_TEXT.invitation], ["CUSTOMER", "sí"]))).toBe(true);
    expect(isListRecord(REMINDER_TEXT.question)).toBe(false);
  });
});
