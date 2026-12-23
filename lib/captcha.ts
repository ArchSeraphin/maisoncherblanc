/**
 * Captcha invisible des formulaires publics (principe ALTCHA) : preuve de calcul
 * sans service tiers, sans cookie et sans clé à créer.
 *
 * `GET /api/captcha` publie un défi : `sel` (`<ms>.<aléa>.`), `defi` =
 * SHA-256(sel + n) pour un nombre `n` tiré entre 0 et NOMBRE_MAX, et une
 * signature HMAC de l'ensemble. Le navigateur cherche `n`
 * (components/site/captcha.ts) et renvoie `<sel><n>.<signature>` dans le champ
 * `captcha`. Rien n'est gardé en mémoire : la signature, recalculée à partir du
 * sel et du nombre, prouve à la fois l'origine du défi et le bon nombre.
 *
 * Complète le jeton signé (lib/jeton-formulaire.ts), ne le remplace pas. L'usage
 * unique passe par la même table `jetons_formulaire`, purgée chaque jour.
 */

import "server-only";
import crypto from "node:crypto";
import { secretSession } from "./env";
import { consommerJeton, type VerdictJeton } from "./jeton-formulaire";

/** Usage inscrit dans `jetons_formulaire` pour les défis déjà servis. */
const USAGE_CAPTCHA = "captcha";

/** Borne haute du nombre à trouver : une à deux secondes de calcul sur un téléphone. */
export const NOMBRE_MAX = 60_000;
export const AGE_MIN_CAPTCHA_MS = 3000;
export const AGE_MAX_CAPTCHA_MS = 4 * 60 * 60 * 1000;

/** Longueur maximale du champ `captcha` (13 + 24 + 5 + 43 caractères et trois points). */
export const LONGUEUR_CAPTCHA = 88;

export type DefiCaptcha = {
  sel: string;
  /** SHA-256 hexadécimal de `sel + n`. */
  defi: string;
  signature: string;
  /** Nombre maximal à essayer (inclus). */
  max: number;
  /** Délai minimal avant l'envoi, en ms depuis la réception du défi. */
  attente: number;
  /** Durée de validité, en ms depuis la réception du défi. */
  validite: number;
};

const REPONSE_RE = /^((\d{13})\.[a-f0-9]{24})\.(0|[1-9]\d{0,4})\.([A-Za-z0-9_-]{43})$/;

/** Clé dérivée du secret de session : le secret lui-même ne signe jamais un captcha. */
function cle(): Buffer {
  return crypto.createHmac("sha256", secretSession()).update("captcha").digest();
}

function condense(sel: string, nombre: number): string {
  return crypto.createHash("sha256").update(`${sel}${nombre}`).digest("hex");
}

function signer(sel: string, defi: string): string {
  return crypto.createHmac("sha256", cle()).update(`${sel}:${defi}`).digest("base64url");
}

/** Nouveau défi. Lève une exception si le secret de session n'est pas configuré. */
export function emettreDefi(maintenant = Date.now()): DefiCaptcha {
  // Le point final sépare le sel du nombre : `sel + n` n'a qu'une lecture possible.
  const sel = `${maintenant}.${crypto.randomBytes(12).toString("hex")}.`;
  const defi = condense(sel, crypto.randomInt(0, NOMBRE_MAX + 1));
  return { sel, defi, signature: signer(sel, defi), max: NOMBRE_MAX, attente: AGE_MIN_CAPTCHA_MS, validite: AGE_MAX_CAPTCHA_MS };
}

/** Signature, nombre et âge de la réponse (ne dit rien d'un rejeu : voir `consommerCaptcha`). */
export function verifierCaptcha(reponse: string, maintenant = Date.now()): VerdictJeton {
  if (!reponse) return "missing";
  const m = REPONSE_RE.exec(reponse);
  if (!m || Number(m[3]) > NOMBRE_MAX) return "invalid";
  const sel = `${m[1]}.`;
  let attendue: string;
  try {
    attendue = signer(sel, condense(sel, Number(m[3])));
  } catch {
    return "invalid";
  }
  const a = Buffer.from(m[4]);
  const b = Buffer.from(attendue);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return "invalid";
  const age = maintenant - Number(m[2]);
  if (age < AGE_MIN_CAPTCHA_MS) return "too-early";
  if (age > AGE_MAX_CAPTCHA_MS) return "expired";
  return "ok";
}

/** Défi valable mais déjà utilisé pour un autre envoi. */
export class CaptchaDejaServi extends Error {
  constructor() {
    super("captcha déjà utilisé");
    this.name = "CaptchaDejaServi";
  }
}

/**
 * Consomme un défi déjà validé (`verifierCaptcha === "ok"`) et exécute `fn` dans
 * la même transaction. À appeler en dernier, une fois tous les champs valides.
 * Lève `CaptchaDejaServi` si le défi a déjà servi : appelé dans `consommerJeton`,
 * cela annule aussi la consommation du jeton. L'identité retenue est le sel.
 */
export function consommerCaptcha<T>(reponse: string, fn: () => T): T {
  const sel = REPONSE_RE.exec(reponse)?.[1];
  if (!sel) throw new CaptchaDejaServi();
  const r = consommerJeton(USAGE_CAPTCHA, sel, fn);
  if (!r.spent) throw new CaptchaDejaServi();
  return r.value;
}
