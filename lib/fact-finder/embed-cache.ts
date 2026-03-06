import { embedText } from '@/lib/(atoms)/ai/embeddings';
import { redisUtils } from '@/lib/(atoms)/cache/redis';
import { DISCOVERY_PHASE_DEFS, PAIN_TAXONOMY, ROOT_CAUSES, SOLUTION_PICTURES } from './static-data';

const EMBED_INDEX_KEY = 'ff:embed:index:v1';

type EmbedSourceType = 'pain_label' | 'root_cause' | 'chip_label' | 'solution_picture';

interface EmbedReference {
  id: string;
  painCode: string;
  text: string;
  sourceType: EmbedSourceType;
  embedding: number[];
}

export interface PainCandidateMatch {
  painCode: string;
  score: number;
  matchedTexts: string[];
  sourceTypes: EmbedSourceType[];
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function normalizeText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

function buildEmbeddingCorpus(): Array<Omit<EmbedReference, 'embedding'>> {
  const refs: Array<Omit<EmbedReference, 'embedding'>> = [];

  for (const [painCode, pain] of Object.entries(PAIN_TAXONOMY)) {
    refs.push({
      id: `${painCode}_label`,
      painCode,
      text: normalizeText(pain.label),
      sourceType: 'pain_label',
    });

    const rootCauses = ROOT_CAUSES[painCode] ?? [];
    for (let i = 0; i < rootCauses.length; i += 1) {
      refs.push({
        id: `${painCode}_root_${i + 1}`,
        painCode,
        text: normalizeText(rootCauses[i]),
        sourceType: 'root_cause',
      });
    }

    const solutionPicture = SOLUTION_PICTURES[painCode];
    if (solutionPicture) {
      refs.push({
        id: `${painCode}_solution`,
        painCode,
        text: normalizeText(solutionPicture),
        sourceType: 'solution_picture',
      });
    }
  }

  for (const [topicId, phase] of Object.entries(DISCOVERY_PHASE_DEFS)) {
    phase.chipOptions.forEach((option, index) => {
      option.painCodes.forEach((painCode) => {
        refs.push({
          id: `${topicId}_chip_${index + 1}_${painCode}`,
          painCode,
          text: normalizeText(option.label),
          sourceType: 'chip_label',
        });
      });
    });
  }

  return refs;
}

export async function ensureEmbeddingCache(): Promise<EmbedReference[]> {
  const cached = await redisUtils.get<EmbedReference[]>(EMBED_INDEX_KEY);
  if (cached && Array.isArray(cached) && cached.length > 0) {
    return cached;
  }

  const corpus = buildEmbeddingCorpus();
  const references: EmbedReference[] = [];
  for (const item of corpus) {
    const result = await embedText(item.text);
    if (!result.success || !result.embedding) continue;
    references.push({
      ...item,
      embedding: result.embedding,
    });
  }

  await redisUtils.set(EMBED_INDEX_KEY, references);
  return references;
}

export async function findPainCandidates(
  userMessage: string,
  threshold = 0.6,
): Promise<PainCandidateMatch[]> {
  const refs = await ensureEmbeddingCache();
  if (refs.length === 0) return [];

  const query = await embedText(userMessage);
  if (!query.success || !query.embedding) return [];

  const grouped = new Map<
    string,
    { score: number; matchedTexts: Set<string>; sourceTypes: Set<EmbedSourceType> }
  >();

  for (const ref of refs) {
    const score = cosineSimilarity(query.embedding, ref.embedding);
    if (score < threshold) continue;
    const existing = grouped.get(ref.painCode) ?? {
      score: -1,
      matchedTexts: new Set<string>(),
      sourceTypes: new Set<EmbedSourceType>(),
    };
    existing.score = Math.max(existing.score, score);
    existing.matchedTexts.add(ref.text);
    existing.sourceTypes.add(ref.sourceType);
    grouped.set(ref.painCode, existing);
  }

  return Array.from(grouped.entries())
    .map(([painCode, data]) => ({
      painCode,
      score: Number(data.score.toFixed(4)),
      matchedTexts: Array.from(data.matchedTexts).slice(0, 6),
      sourceTypes: Array.from(data.sourceTypes),
    }))
    .sort((a, b) => b.score - a.score);
}
