import type { UserProfile } from './types.js';

// Profils de démo (mock Helios Robotics). FACTICE : la gateway ne transmet que `x-user-id`.
// En attendant un vrai profil (email dans le JWT ou appel à l'authentication-service),
// l'en-tête optionnel `x-user-email` passe avant la table.
export const DEMO_DOMAIN = 'helios-robotics.example';

const demo = (id: string, name: string, local: string, role: string, team: string): UserProfile => ({
  id, name, role, team, email: `${local}@${DEMO_DOMAIN}`, domain: DEMO_DOMAIN,
});

export const DEMO_PROFILES: Record<string, UserProfile> = Object.fromEntries([
  demo('camille', 'Camille Martin', 'camille.martin', 'Directrice générale', 'Direction'),
  demo('thomas', 'Thomas Petit', 'thomas.petit', 'Responsable financier', 'Finance'),
  demo('hugo', 'Hugo Bernard', 'hugo.bernard', 'Lead développeur paiement', 'Tech'),
  demo('lea', 'Léa Dubois', 'lea.dubois', 'Déléguée à la protection des données (DPO)', 'Juridique'),
  demo('sarah', 'Sarah Moreau', 'sarah.moreau', 'Responsable produit', 'Produit'),
  demo('julien', 'Julien Roux', 'julien.roux', 'Responsable support', 'Support'),
  demo('ines', 'Inès Garcia', 'ines.garcia', 'Responsable marketing', 'Marketing'),
  demo('alex', 'Alex Laurent', 'alex.laurent', 'Développeur back-end (nouvel arrivant)', 'Tech'),
].map((profile) => [profile.id, profile]));

const EMAIL = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/;

export function resolveProfile(userId: string, emailHeader?: string): UserProfile {
  const base = DEMO_PROFILES[userId] ?? Object.values(DEMO_PROFILES).find((p) => p.email === emailHeader?.toLowerCase());
  const email = emailHeader?.trim().toLowerCase();
  const match = email ? EMAIL.exec(email) : null;
  if (base && (!match || base.email === email)) return { ...base, id: userId };
  if (match && email) {
    return { id: userId, email, domain: match[1]!, name: email.split('@')[0]!, role: base?.role ?? 'Collaborateur', team: base?.team ?? 'inconnue' };
  }
  return { id: userId, email: `${userId}@${DEMO_DOMAIN}`, domain: DEMO_DOMAIN, name: userId, role: 'Collaborateur', team: 'inconnue' };
}
