// Gemini integration through Firebase AI Logic (firebase/ai).
// The Gemini Developer API is called from the client via Firebase, so no API
// key is shipped in the bundle and App Check can be enforced in production.
import { getAI, getGenerativeModel, GoogleAIBackend, Schema } from 'firebase/ai';
import { fallbackAnalyse, normaliseAnalysis } from './logic.js';

const MODEL = import.meta.env.VITE_GEMINI_MODEL || 'gemini-2.5-flash';

// Structured output: Gemini must answer in exactly this JSON shape.
const analysisSchema = Schema.object({
  properties: {
    title: Schema.string({ description: 'Short listing title, max 8 words' }),
    dietType: Schema.enumString({ enum: ['veg', 'non-veg', 'vegan'] }),
    allergens: Schema.array({
      items: Schema.enumString({ enum: ['dairy', 'gluten', 'nuts', 'egg', 'seafood', 'soy'] }),
    }),
    shelfLifeHours: Schema.integer({ description: 'Conservative safe hours at room temperature after preparation (1-24)' }),
    storageTip: Schema.string({ description: 'One-sentence food-safety tip for the person collecting it' }),
  },
});

let model = null;

function getModel(app) {
  if (!model) {
    const ai = getAI(app, { backend: new GoogleAIBackend() });
    model = getGenerativeModel(ai, {
      model: MODEL,
      generationConfig: { responseMimeType: 'application/json', responseSchema: analysisSchema, temperature: 0.2 },
      systemInstruction:
        'You help a campus food-rescue app in India. Given a description of surplus cooked or packaged food, ' +
        'classify it and estimate a CONSERVATIVE safe shelf life at room temperature. When unsure, choose the shorter time. ' +
        'Only list allergens that are clearly implied by the dishes named.',
    });
  }
  return model;
}

/**
 * Analyses a food description with Gemini. Falls back to rule-based analysis
 * when Firebase is not configured or the call fails, so posting never blocks.
 */
export async function analyseFood(description, app) {
  if (!app) return { ...fallbackAnalyse(description), note: 'Demo mode: rule-based analysis' };
  try {
    const result = await getModel(app).generateContent(`Food description: """${description}"""`);
    const parsed = JSON.parse(result.response.text());
    return normaliseAnalysis(parsed, description);
  } catch (err) {
    console.warn('[FoodBridge] Gemini unavailable, using rules:', err?.message);
    return { ...fallbackAnalyse(description), note: 'Gemini unavailable: rule-based analysis used' };
  }
}
