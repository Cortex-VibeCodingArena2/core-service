import { z } from 'zod';

export interface OrgMember {
  id: string;
  name: string;
  email: string;
  role: string;
  department: string;
  managerId?: string;
}

/**
 * Organigramme de démonstration aligné sur `DEMO_PROFILES` (`src/agent/profiles.ts`).
 * - alexandre : Direction / CEO (racine, sans manager)
 * - claire (Finance), thomas (Tech), camille (DPO / RH-Juridique) → alexandre
 * - marc, lucas (Tech) → thomas
 * - sophie (Finance, comptabilité) → claire
 */
export const SEED_ORG_MEMBERS: OrgMember[] = [
  {
    id: 'alexandre',
    name: 'Alexandre Moreau',
    email: 'alexandre@cortex-demo.fr',
    role: 'direction',
    department: 'Direction',
  },
  {
    id: 'claire',
    name: 'Claire Laurent',
    email: 'claire@cortex-demo.fr',
    role: 'finance',
    department: 'Finance',
    managerId: 'alexandre',
  },
  {
    id: 'thomas',
    name: 'Thomas Bernard',
    email: 'thomas@cortex-demo.fr',
    role: 'tech',
    department: 'Tech',
    managerId: 'alexandre',
  },
  {
    id: 'camille',
    name: 'Camille Petit',
    email: 'camille@cortex-demo.fr',
    role: 'dpo',
    department: 'RH / Juridique',
    managerId: 'alexandre',
  },
  {
    id: 'marc',
    name: 'Marc Lefèvre',
    email: 'marc.lefevre@cortex-demo.fr',
    role: 'tech',
    department: 'Tech',
    managerId: 'thomas',
  },
  {
    id: 'sophie',
    name: 'Sophie Garnier',
    email: 'sophie.garnier@cortex-demo.fr',
    role: 'finance',
    department: 'Finance',
    managerId: 'claire',
  },
  {
    id: 'lucas',
    name: 'Lucas Roux',
    email: 'lucas.roux@cortex-demo.fr',
    role: 'tech',
    department: 'Tech',
    managerId: 'thomas',
  },
];

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function containsFullName(text: string, name: string): boolean {
  if (!name.includes(' ')) return false;
  for (let start = text.indexOf(name); start !== -1; start = text.indexOf(name, start + 1)) {
    const end = start + name.length;
    if (!/[a-z0-9]/.test(text[start - 1] ?? '') && !/[a-z0-9]/.test(text[end] ?? '')) return true;
  }
  return false;
}

/**
 * Relie un texte libre (nom, prénom, e-mail, `Nom <email>`, identifiant) à un membre de l'organigramme.
 * Fonction pure, insensible à la casse et aux accents ; évite toute correspondance ambiguë.
 */
export function findMemberByNameOrEmail(
  org: readonly OrgMember[],
  text: string | null | undefined,
): OrgMember | undefined {
  if (!text || org.length === 0) return undefined;
  const raw = text.trim();
  if (!raw) return undefined;

  // 1. E-mail exact ou extrait (ex. "Marc Lefèvre <marc.lefevre@cortex-demo.fr>")
  const addresses = raw.toLowerCase().split(/[\s<>,"'()]+/).filter((token) => token.includes('@'));
  if (addresses.length > 0) {
    const byEmail = new Map<string, OrgMember>();
    for (const member of org) {
      const address = member.email.trim().toLowerCase();
      if (!byEmail.has(address)) byEmail.set(address, member);
    }
    for (const address of addresses) {
      const member = byEmail.get(address);
      if (member) return member;
    }
  }

  const needle = normalizeText(raw);
  if (!needle) return undefined;

  // 2. Identifiant ou e-mail exact
  const byIdOrEmail = org.find(
    (m) => m.id.trim().toLowerCase() === needle || m.email.trim().toLowerCase() === needle,
  );
  if (byIdOrEmail) return byIdOrEmail;

  // 3. Nom complet exact (insensible aux accents)
  const byFullName = org.find((m) => normalizeText(m.name) === needle);
  if (byFullName) return byFullName;

  // 4. Texte nettoyé des balises/parenthèses (ex. "Camille (DPO)", "Claire (Finance)")
  const cleaned = normalizeText(raw.replace(/<[^<>]*>|\([^()]*\)/g, ' '));
  if (!cleaned) return undefined;

  const byCleanedExact = org.find(
    (m) => m.id.trim().toLowerCase() === cleaned || normalizeText(m.name) === cleaned,
  );
  if (byCleanedExact) return byCleanedExact;

  // 5. Prénom unique (ex. "Alexandre" → "Alexandre Moreau", ou "Alexandre Moreau" → "Alexandre")
  const firstToken = cleaned.split(' ')[0];
  if (firstToken) {
    const byFirstName = org.filter((m) => {
      const memberFirst = normalizeText(m.name).split(' ')[0];
      return memberFirst === cleaned || (memberFirst === firstToken && normalizeText(m.name) === firstToken);
    });
    if (byFirstName.length === 1) return byFirstName[0];
  }

  // 6. Présence d'un nom complet (>= 2 mots) en limite de mot dans le texte
  const contained = org.filter((m) => containsFullName(cleaned, normalizeText(m.name)));
  if (contained.length === 1) return contained[0];

  return undefined;
}

export const orgMemberSchema = z.object({
  id: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().max(320).pipe(z.email()),
  role: z.string().trim().min(1).max(64),
  department: z.string().trim().min(1).max(120),
  managerId: z.string().trim().max(128).nullable().optional().transform((v) => (v && v.length > 0 ? v : undefined)),
});

export const orgImportSchema = z.object({
  members: z.array(orgMemberSchema).max(5_000),
  mode: z.enum(['replace', 'merge']).default('replace'),
});

export type OrgImportMode = 'replace' | 'merge';

export type OrgImportValidation =
  | { ok: true; members: OrgMember[] }
  | { ok: false; reason: string };

/**
 * Valide un import d'organigramme (`replace` ou `merge`) :
 * - identifiants uniques dans le lot ;
 * - chaque `managerId` existe (dans le lot, ou dans l'existant en mode `merge`) ;
 * - aucun cycle dans la hiérarchie ;
 * - au moins une racine en mode `replace`.
 */
export function validateOrgImport(
  incoming: readonly OrgMember[],
  existing: readonly OrgMember[],
  mode: OrgImportMode,
): OrgImportValidation {
  const seenIncoming = new Set<string>();
  for (const member of incoming) {
    if (seenIncoming.has(member.id)) {
      return { ok: false, reason: `duplicate_id:${member.id}` };
    }
    seenIncoming.add(member.id);
  }

  const mergedMap = new Map<string, OrgMember>();
  if (mode === 'merge') {
    for (const member of existing) {
      mergedMap.set(member.id, member);
    }
  }
  for (const member of incoming) {
    mergedMap.set(member.id, member);
  }
  const merged = [...mergedMap.values()];

  for (const member of merged) {
    if (member.managerId && !mergedMap.has(member.managerId)) {
      return { ok: false, reason: `unknown_manager:${member.managerId}` };
    }
  }

  const checked = new Set<string>();
  for (const member of merged) {
    if (checked.has(member.id)) continue;
    const path = new Set<string>();
    let current: OrgMember | undefined = member;
    while (current) {
      if (path.has(current.id)) {
        return { ok: false, reason: `cycle:${current.id}` };
      }
      if (checked.has(current.id)) break;
      path.add(current.id);
      current = current.managerId ? mergedMap.get(current.managerId) : undefined;
    }
    for (const id of path) checked.add(id);
  }

  if (mode === 'replace' && !merged.some((m) => !m.managerId)) {
    return { ok: false, reason: 'no_root' };
  }

  return { ok: true, members: merged };
}
