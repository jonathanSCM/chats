import { z } from "zod";
import { refreshUsdRate } from "@/server/services/exchange-rate";

const payload = z.object({ organizationId: z.string() });

/** Una vez al día por organización (ver api/cron/tick). Si falla se reintenta; mientras tanto vale el anterior. */
export async function handleExchangeRateSync(rawPayload: unknown): Promise<void> {
  await refreshUsdRate(payload.parse(rawPayload).organizationId);
}
