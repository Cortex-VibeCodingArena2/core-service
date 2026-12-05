import { demoCompany, demoPersonas } from '../demo-data.js';
import type { UserProfile } from './types.js';

// Profils de démo lus dans le repo `demo-data` (alignés avec authentication-service, integration-service et le front).
// La gateway transmet x-user-id, x-user-role et x-user-email issus du JWT vérifié.
export const DEMO_DOMAIN = demoCompany()?.domain ?? 'cortex-demo.fr';

const demo = (id: string, name: string, local: string, role: string, team: string): UserProfile => ({
  id, name, role, team, email: `${local}@${DEMO_DOMAIN}`, domain: DEMO_DOMAIN,
});

const FALLBACK_PROFILES: UserProfile[] = [
  demo('alexandre', 'Alexandre', 'alexandre', 'direction', 'Direction'),
  demo('claire', 'Claire Laurent', 'claire', 'finance', 'Finance'),
  demo('thomas', 'Thomas Bernard', 'thomas', 'tech', 'Tech'),
  demo('camille', 'Camille Petit', 'camille', 'dpo', 'RH / DPO'),
  demo('marc', 'Marc Lefèvre', 'marc.lefevre', 'tech', 'Tech'),
];

const loadedProfiles: UserProfile[] = (demoPersonas() ?? []).map((p) => ({
  id: p.id,
  name: p.name,
  email: p.email.toLowerCase(),
  domain: p.email.includes('@') ? p.email.split('@')[1]!.toLowerCase() : DEMO_DOMAIN,
  role: p.role.toLowerCase(),
  team: p.service,
}));

export const DEMO_PROFILES: Record<string, UserProfile> = Object.fromEntries(
  (loadedProfiles.length > 0 ? loadedProfiles : FALLBACK_PROFILES).map((profile) => [profile.id, profile]),
);

const TEAM_BY_ROLE: Record<string, string> = {
  direction: 'Direction',
  finance: 'Finance',
  tech: 'Tech',
  dpo: 'RH / Juridique',
};

const ROLE = /^[a-zA-Z0-9_-]{1,64}$/;

export function resolveProfile(userId: string, emailHeader?: string, roleHeader?: string): UserProfile {
  const base = DEMO_PROFILES[userId] ?? Object.values(DEMO_PROFILES).find((p) => p.email === emailHeader?.toLowerCase());
  const email = emailHeader?.trim().toLowerCase() ?? '';
  const [local, domain, extra] = email.split('@');
  const validEmail = local && domain && extra === undefined && !/\s/.test(email) && domain.slice(1, -1).includes('.');
  const role = roleHeader && ROLE.test(roleHeader.trim()) ? roleHeader.trim().toLowerCase() : (base?.role ?? 'collaborateur');
  const team = TEAM_BY_ROLE[role] ?? base?.team ?? 'inconnue';

  if (base && (!validEmail || base.email === email)) return { ...base, id: userId, role, team };
  if (validEmail) {
    return { id: userId, email, domain, name: base?.name ?? local, role, team };
  }
  return { id: userId, email: `${userId}@${DEMO_DOMAIN}`, domain: DEMO_DOMAIN, name: base?.name ?? userId, role, team };
}
