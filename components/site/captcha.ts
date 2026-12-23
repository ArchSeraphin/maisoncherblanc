/**
 * Captcha invisible, côté navigateur (serveur : lib/captcha.ts). Module partagé
 * par le formulaire de contact et la fiche mariage.
 *
 * Le défi est demandé et résolu au premier contact avec le formulaire
 * (`preparer`), par petits lots asynchrones : la page reste fluide. À l'envoi,
 * `envoyer` attend la solution et le délai minimal au lieu d'échouer, joint le
 * champ `captcha`, puis prépare un nouveau défi si l'envoi n'a pas abouti.
 */

import type { EtatAction } from "@/lib/formulaire";

type Defi = { sel: string; defi: string; signature: string; max: number; attente: number; validite: number };
type Action = (prec: EtatAction, fd: FormData) => Promise<EtatAction>;

/** Condensats calculés d'un coup avant de rendre la main à la page. */
const LOT = 250;
/** Marge sur le délai minimal et sur la fin de validité. */
const MARGE_ATTENTE_MS = 150;
const MARGE_VALIDITE_MS = 5 * 60 * 1000;

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function octets(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
}

/** Cherche `n` tel que SHA-256(sel + n) = defi. */
async function resoudre({ sel, defi, max }: Defi): Promise<number> {
  const cible = octets(defi);
  const encodeur = new TextEncoder();
  for (let debut = 0; debut <= max; debut += LOT) {
    const taille = Math.min(LOT, max - debut + 1);
    const lot = await Promise.all(Array.from({ length: taille }, (_, i) => crypto.subtle.digest("SHA-256", encodeur.encode(`${sel}${debut + i}`))));
    const i = lot.findIndex((d) => new Uint8Array(d).every((o, k) => o === cible[k]));
    if (i >= 0) return debut + i;
  }
  throw new Error("captcha sans solution");
}

async function obtenirReponse(): Promise<{ reponse: string; expire: number }> {
  const res = await fetch("/api/captcha", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`captcha : HTTP ${res.status}`);
  const defi = (await res.json()) as Defi;
  const expire = Date.now() + defi.validite - MARGE_VALIDITE_MS;
  const [nombre] = await Promise.all([resoudre(defi), pause(defi.attente + MARGE_ATTENTE_MS)]);
  return { reponse: `${defi.sel}${nombre}.${defi.signature}`, expire };
}

/** Un captcha par formulaire : `const [captcha] = useState(creerCaptcha)`. */
export function creerCaptcha() {
  let courant: ReturnType<typeof obtenirReponse> | null = null;

  /** Lance la préparation si rien n'est en cours (sans effet sinon). */
  function preparer(): void {
    if (courant) return;
    const essai = obtenirReponse();
    courant = essai;
    // Échec (réseau, serveur) : oublié, le prochain contact ou l'envoi réessaie.
    essai.catch(() => {
      if (courant === essai) courant = null;
    });
  }

  /** Réponse valable, ou `""` après deux échecs (le serveur répond alors « verifier »). */
  async function prendre(): Promise<string> {
    for (let essai = 0; essai < 2; essai++) {
      preparer();
      try {
        const r = await courant!;
        courant = null;
        if (Date.now() < r.expire) return r.reponse;
      } catch {
        courant = null;
      }
    }
    return "";
  }

  /** Envoie le formulaire avec sa preuve de calcul. */
  async function envoyer(action: Action, prec: EtatAction, fd: FormData): Promise<EtatAction> {
    fd.set("captcha", await prendre());
    const etat = await action(prec, fd);
    if (!etat.ok) preparer();
    return etat;
  }

  return { preparer, envoyer };
}
