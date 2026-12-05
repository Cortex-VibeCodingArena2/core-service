import { SKILLS, isSkillName, loadSkillContent } from '../skills/index.js';
import type { NumberedPassage } from './context.js';
import { formatPassage } from './context.js';
import type { Corpus, LookupProcesses, Passage, SearchKnowledge, ToolDef, UserIdentity } from './types.js';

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
    // Seules les sources réellement citées sont renvoyées : une réponse sans citation n'affiche aucune source.
    return this.all().filter((p) => ids.has(p.id));
  }
}

export const TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'search_internal',
      description: "Cherche dans le corpus interne de l'entreprise (mails, docs, agenda, tickets, trésorerie), filtré selon le rôle et les droits de l'utilisateur. Renvoie des passages étiquetés [Sn] à citer.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Requête en français, précise (mots-clés, nom, projet).' },
          k: { type: 'integer', minimum: 1, maximum: 12, description: 'Nombre de passages (8 par défaut).' },
          content_type: {
            type: 'array',
            items: { type: 'string', enum: ['message', 'doc', 'event', 'file', 'ticket'] },
            description: 'Restreint aux types de contenu internes donnés.',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_legal',
      description: 'Cherche dans le corpus juridique public (RGPD, AI Act, fiches CNIL, Code du travail). Renvoie des passages étiquetés [Sn] à citer.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Requête juridique en français (article, obligation, délai).' },
          k: { type: 'integer', minimum: 1, maximum: 12, description: 'Nombre de passages (8 par défaut).' },
          law: { type: 'string', description: 'Restreint à un texte juridique, ex. RGPD, AI Act, CNIL, Code du travail.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_processes',
      description: "Cherche les processus validés de l'entreprise (étapes dans l'ordre, règles à respecter, processus appelés). À utiliser dès que la personne demande comment faire une tâche, dans quel ordre, ou quelle est la procédure.",
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'La tâche ou la situation, en français (ex. « commander une prestation à un fournisseur »).' } },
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
];

export type ToolContext = {
  user: UserIdentity;
  search: SearchKnowledge;
  processes?: LookupProcesses;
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

async function runCorpusSearch(corpus: Corpus, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const query = typeof args['query'] === 'string' ? args['query'].trim() : '';
  if (!query) return { content: 'Erreur : paramètre query manquant.', summary: 'requête vide' };
  const k = typeof args['k'] === 'number' ? Math.min(Math.max(Math.trunc(args['k']), 1), 12) : 8;
  const contentType = corpus === 'internal' && Array.isArray(args['content_type'])
    ? args['content_type'].filter((t): t is string => typeof t === 'string')
    : undefined;
  const law = corpus === 'legal' && typeof args['law'] === 'string' && args['law'] ? args['law'] : undefined;
  const passages = ctx.sources.add(await ctx.search({
    query,
    user: ctx.user,
    k,
    filters: { corpus, ...(contentType?.length ? { contentType } : {}), ...(law ? { law } : {}) },
  }));
  return {
    content: passages.length === 0 ? 'Aucun passage trouvé pour cette requête.' : passages.map(formatPassage).join('\n\n'),
    summary: `${passages.length} passage(s) [${corpus}] pour « ${query} »`,
  };
}

export async function runTool(name: string, rawArgs: string, ctx: ToolContext): Promise<ToolResult> {
  const args = parseArgs(rawArgs);
  switch (name) {
    case 'search_internal':
      return runCorpusSearch('internal', args, ctx);
    case 'search_legal':
      return runCorpusSearch('legal', args, ctx);
    case 'search_processes': {
      const query = typeof args['query'] === 'string' ? args['query'].trim() : '';
      if (!query) return { content: 'Erreur : paramètre query manquant.', summary: 'requête vide' };
      if (!ctx.processes) return { content: 'Aucun processus enregistré.', summary: 'processus indisponibles' };
      const content = await ctx.processes(query);
      return { content, summary: `processus pour « ${query} »` };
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
    default:
      return { content: `Outil inconnu : ${name}.`, summary: `outil inconnu ${name}` };
  }
}
