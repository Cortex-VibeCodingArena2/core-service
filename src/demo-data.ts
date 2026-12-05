import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

/**
 * Entreprise fictive de la démo, lue dans le repo `demo-data` (source de vérité partagée avec
 * authentication-service, integration-service et le front). Par défaut, ce repo est cloné à côté
 * de celui-ci ; `DEMO_DATA_DIR` permet de pointer ailleurs (volume Docker, CI).
 * Si `demo-data` est absent (ex. conteneur isolé), les helpers renvoient `undefined` pour permettre
 * un repli sans bloquer le démarrage.
 */
export const personaSchema = z.object({
  id: z.string().regex(/^[a-z-]{1,32}$/),
  first_name: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
  service: z.string(),
  job_title: z.string().optional(),
});
export type DemoPersona = z.infer<typeof personaSchema>;

export const companySchema = z.object({
  name: z.string(),
  domain: z.string(),
  description: z.string().optional(),
  partner_domains: z.array(z.string()).default([]),
});
export type DemoCompany = z.infer<typeof companySchema>;

const metadata = z.record(z.string(), z.unknown()).optional();
const storyBase = {
  id: z.string(),
  days_ago: z.number().int(),
  title: z.string(),
  read_roles: z.array(z.string()).optional(),
};
export const storyMailSchema = z.object({
  ...storyBase,
  from: z.string(),
  to: z.array(z.string()),
  content: z.string(),
  metadata,
});
export const storyDocSchema = z.object({
  ...storyBase,
  owner: z.string(),
  content: z.string(),
  visibility: z.enum(['public', 'domain', 'restricted', 'private']),
  shared_with: z.array(z.string()).default([]),
  metadata,
});
export const storyMeetingSchema = z.object({
  ...storyBase,
  organizer: z.string(),
  attendees: z.array(z.string()),
  description: z.string(),
});

export type DemoStoryMail = z.infer<typeof storyMailSchema>;
export type DemoStoryDoc = z.infer<typeof storyDocSchema>;
export type DemoStoryMeeting = z.infer<typeof storyMeetingSchema>;

const DEFAULT_DIR = new URL('../../demo-data/', import.meta.url);

export function demoDataDir(): URL {
  const configured = process.env['DEMO_DATA_DIR']?.trim();
  if (!configured) return DEFAULT_DIR;
  const path = isAbsolute(configured) ? configured : resolve(process.cwd(), configured);
  return pathToFileURL(path.endsWith('/') || path.endsWith('\\') ? path : `${path}/`);
}

export const hasDemoData = () => existsSync(new URL('personas.json', demoDataDir()));

const cache = new Map<string, unknown>();
function readOptional<T>(path: string, schema: z.ZodType<T, unknown>): T | undefined {
  const file = new URL(path, demoDataDir());
  const key = file.href;
  if (cache.has(key)) return cache.get(key) as T;
  if (!existsSync(file)) return undefined;
  const value = schema.parse(JSON.parse(readFileSync(file, 'utf8')));
  cache.set(key, value);
  return value;
}

export const demoCompany = () => readOptional('company.json', companySchema);
export const demoPersonas = () => readOptional('personas.json', z.array(personaSchema));
export const demoStory = {
  gmail: () => readOptional('story/gmail.json', z.array(storyMailSchema)),
  drive: () => readOptional('story/drive.json', z.array(storyDocSchema)),
  calendar: () => readOptional('story/calendar.json', z.array(storyMeetingSchema)),
};

export function demoDpoContact(): string {
  const dpo = demoPersonas()?.find((p) => p.role.toLowerCase() === 'dpo');
  return dpo ? `${dpo.first_name} (DPO)` : 'Camille (DPO)';
}

export const resetDemoDataCache = () => cache.clear();
