import { getCostInsights } from '../cache/stats.js';
import { SKILLS, isSkillName, loadSkillContent } from '../skills/index.js';
import type { NumberedPassage } from './context.js';
import type { Passage, SearchKnowledge, ToolDef, UserIdentity } from './types.js';
import { formatPassage } from './context.js';

/** Numérote les passages vus pendant une réponse (S1, S2…) sans doublon. */
export class SourceRegistry {
  private readonly byKey = new Map<string, NumberedPassage>();

  add(passages: Passage[]): NumberedPassage[] {
    return passages.map((passage) => {
      const key = `${passage.documentKey}\u0000${passage.excerpt}`;
      let numbered = this.byKey.get(key);
      if (!numbered) {
        numbered = { ...passage, id: `S${this.byKey.size + 1}` };
        this.byKey.set(key, numbered);
      }
      return numbered;
    });
  }

  all(): NumberedPassage[] {
    return [...this.byKey.values()];
  }

  /** Sources citées dans le texte ([S1], [S2][S3]…) ; toutes celles vues si aucune n'est citée. */
  cited(answer: string): NumberedPassage[] {
    const ids = new Set([...answer.matchAll(/\[(S\d+)\]/g)].map((m) => m[1]));
    const cited = this.all().filter((p) => ids.has(p.id));
    return cited.length > 0 ? cited : this.all();
  }
}

export const TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'search_knowledge',
      description: "Cherche dans la base de l'entreprise (mails, docs, agenda) et dans les textes juridiques, en respectant les droits de l'utilisateur. Renvoie des passages étiquetés [Sn] à citer.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Requête en français, précise (mots-clés, nom, article).' },
          k: { type: 'integer', minimum: 1, maximum: 12, description: 'Nombre de passages (8 par défaut).' },
          content_type: {
            type: 'array',
            items: { type: 'string', enum: ['message', 'doc', 'event', 'file', 'ticket', 'regulation'] },
            description: 'Restreint aux types de contenu donnés.',
          },
          law: { type: 'string', description: 'Restreint à un texte juridique, ex. RGPD, AI Act, CNIL.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'load_skill',
      description: "Charge les instructions complètes d'un skill de l'index (démarche, format de sortie). À appeler avant de traiter une demande qui correspond à ce skill.",
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', enum: SKILLS.map((s) => s.name) } },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_cost_insights',
      description: "Renvoie les compteurs de coûts de Cortex : tokens consommés, tokens servis par le cache, réponses servies par le cache, euros dépensés et économisés.",
      parameters: { type: 'object', properties: {} },
    },
  },
];

export type ToolContext = {
  user: UserIdentity;
  search: SearchKnowledge;
  sources: SourceRegistry;
  loadedSkills: Set<string>;
};

export type ToolResult = { content: string; summary: string };

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw || '{}');
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function runTool(name: string, rawArgs: string, ctx: ToolContext): Promise<ToolResult> {
  const args = parseArgs(rawArgs);
  switch (name) {
    case 'search_knowledge': {
      const query = typeof args['query'] === 'string' ? args['query'].trim() : '';
      if (!query) return { content: 'Erreur : paramètre query manquant.', summary: 'requête vide' };
      const k = typeof args['k'] === 'number' ? Math.min(Math.max(Math.trunc(args['k']), 1), 12) : 8;
      const contentType = Array.isArray(args['content_type']) ? args['content_type'].filter((t): t is string => typeof t === 'string') : undefined;
      const law = typeof args['law'] === 'string' && args['law'] ? args['law'] : undefined;
      const passages = ctx.sources.add(await ctx.search({
        query, user: ctx.user, k,
        ...(contentType?.length || law ? { filters: { ...(contentType?.length ? { contentType } : {}), ...(law ? { law } : {}) } } : {}),
      }));
      return {
        content: passages.length === 0 ? 'Aucun passage trouvé pour cette requête.' : passages.map(formatPassage).join('\n\n'),
        summary: `${passages.length} passage(s) pour « ${query} »`,
      };
    }
    case 'load_skill': {
      const skill = typeof args['name'] === 'string' ? args['name'] : '';
      if (!isSkillName(skill)) {
        return { content: `Skill inconnu : « ${skill} ». Skills disponibles : ${SKILLS.map((s) => s.name).join(', ')}.`, summary: `skill inconnu ${skill}` };
      }
      if (ctx.loadedSkills.has(skill)) return { content: `Le skill ${skill} est déjà chargé : suis ses instructions.`, summary: `${skill} déjà chargé` };
      const content = await loadSkillContent(skill);
      ctx.loadedSkills.add(skill);
      return { content: `# Skill ${skill}\n${content}`, summary: `skill ${skill} chargé` };
    }
    case 'get_cost_insights':
      return { content: JSON.stringify(getCostInsights(), null, 2), summary: 'compteurs de coûts' };
    default:
      return { content: `Outil inconnu : ${name}.`, summary: `outil inconnu ${name}` };
  }
}
