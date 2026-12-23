/** `GET /api/captcha` : un défi neuf à chaque appel (lib/captcha.ts), jamais mis en cache. */

import { emettreDefi } from "@/lib/captcha";

export const dynamic = "force-dynamic";

const EN_TETES = { "Cache-Control": "no-store" };

export function GET(): Response {
  try {
    return Response.json(emettreDefi(), { headers: EN_TETES });
  } catch (err) {
    console.error("[captcha] défi impossible :", err instanceof Error ? err.message : err);
    return Response.json({ erreur: "indisponible" }, { status: 503, headers: EN_TETES });
  }
}
