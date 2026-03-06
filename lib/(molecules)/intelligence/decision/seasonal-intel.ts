/**
 * Decision Engine — Seasonal Intelligence
 *
 * Uses Llama (lightweight, fast) to suggest which nail/beauty services
 * tend to be popular at this time of year. The result is used as a
 * scoring boost in client-finder to prioritize clients whose preferred
 * services align with seasonal demand.
 *
 * Results are cached in-memory for the process lifetime (refreshes daily).
 */

import { generateJSON } from '@/lib/(atoms)/ai/bedrock';

const LOG_PREFIX = '[SeasonalIntel]';

interface SeasonalHints {
  popularServices: string[];
  reasoning: string;
  cachedAt: string;
}

let _cache: SeasonalHints | null = null;

export async function getSeasonalServiceHints(
  businessServiceNames: string[]
): Promise<{ popularServices: string[]; reasoning: string }> {
  const todayStr = new Date().toISOString().split('T')[0];

  if (_cache && _cache.cachedAt === todayStr) {
    return { popularServices: _cache.popularServices, reasoning: _cache.reasoning };
  }

  const now = new Date();
  const month = now.toLocaleString('en-US', { month: 'long' });
  const season = getSeason(now.getMonth());

  const prompt = `You work at a nail salon. It's ${month} (${season}).

The salon offers these services:
${businessServiceNames.map((s) => `- ${s}`).join('\n')}

Which 3-5 of these specific services tend to be most in-demand this time of year? Think about:
- Weather (hands/feet exposure, dry skin, humidity)
- Holidays and events coming up
- Wedding/prom/graduation season
- General seasonal beauty trends

Return JSON:
{
  "popularServices": ["exact service name 1", "exact service name 2", ...],
  "reasoning": "One sentence explaining the seasonal trend"
}

IMPORTANT: Only pick from the exact service names listed above. If none are obviously seasonal, pick the 3 most universally popular.`;

  try {
    const result = await generateJSON<{ popularServices: string[]; reasoning: string }>(prompt, {
      model: 'llama',
      maxTokens: 256,
      temperature: 0.3,
      feature: 'intelligence:seasonal-intel',
    });

    if (result.success && result.data?.popularServices?.length) {
      const hints = {
        popularServices: result.data.popularServices.filter(
          (s: string) => typeof s === 'string'
        ),
        reasoning: result.data.reasoning || '',
        cachedAt: todayStr,
      };
      _cache = hints;
      console.log(`${LOG_PREFIX} Seasonal hints: ${hints.popularServices.join(', ')} (${hints.reasoning})`);
      return { popularServices: hints.popularServices, reasoning: hints.reasoning };
    }
  } catch (err) {
    console.warn(`${LOG_PREFIX} Llama seasonal call failed:`, err);
  }

  return { popularServices: [], reasoning: '' };
}

function getSeason(month: number): string {
  if (month >= 2 && month <= 4) return 'spring';
  if (month >= 5 && month <= 7) return 'summer';
  if (month >= 8 && month <= 10) return 'fall';
  return 'winter';
}
