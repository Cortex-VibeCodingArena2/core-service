import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Registre des skills : le nom et la description d'une ligne sont TOUJOURS dans le contexte.
// Le contenu complet (`<nom>/SKILL.md`) n'est lu que lorsque l'agent appelle `load_skill`.
export const SKILLS = [
  { name: 'onboarding', description: "Répondre à un nouvel arrivant (qui décide de quoi, comment on fait, qui contacter) et générer un plan d'intégration selon son poste." },
  { name: 'doc-drift', description: 'Détecter les documents obsolètes ou qui se contredisent, et dire lequel fait foi.' },
  { name: 'bus-factor', description: "Repérer les savoirs détenus par une seule personne, simuler son départ et préparer l'interview de transfert." },
  { name: 'conformite', description: "Croiser process et incidents internes avec le RGPD, l'AI Act et les fiches CNIL (conservation des données, violations, délais)." },
  { name: 'tresorier', description: "Analyser la trésorerie de l'entreprise, les prévisions financières et les dérives de coûts (ex. dérive cloud)." },
  { name: 'planification', description: 'Détecter les tâches ou projets en double et suivre la charge des équipes.' },
  { name: 'verification', description: "Vérifier ses propres affirmations sur les sources internes et juridiques, relever les contradictions et indiquer le niveau de confiance." },
] as const;

export type SkillName = (typeof SKILLS)[number]['name'];

export function isSkillName(value: string): value is SkillName {
  return SKILLS.some((skill) => skill.name === value);
}

/** Index des skills, tel qu'il est inséré dans le contexte (texte stable, ordre fixe). */
export function skillIndexText(): string {
  return SKILLS.map((skill) => `- ${skill.name} : ${skill.description}`).join('\n');
}

const contents = new Map<SkillName, string>();

// En dev (tsx), les SKILL.md sont à côté de ce fichier ; après `tsc`, dist/ ne les contient pas :
// on retombe alors sur src/skills depuis la racine du projet.
const candidates = (name: SkillName) => [
  join(fileURLToPath(new URL('.', import.meta.url)), name, 'SKILL.md'),
  join(process.cwd(), 'src', 'skills', name, 'SKILL.md'),
];

export async function loadSkillContent(name: SkillName): Promise<string> {
  const cached = contents.get(name);
  if (cached !== undefined) return cached;
  for (const path of candidates(name)) {
    try {
      const text = (await readFile(path, 'utf8')).trim();
      contents.set(name, text);
      return text;
    } catch {
      // essaie le chemin suivant
    }
  }
  throw new Error(`SKILL.md introuvable pour ${name}`);
}
