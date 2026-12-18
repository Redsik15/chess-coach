// Narrator · Narrador. Redacta en español las cartas del entrenador.
// Por defecto usa plantillas; si hay ANTHROPIC_API_KEY intenta un texto más rico con Claude
// y, ante cualquier falla, vuelve a la plantilla. Nunca lanza excepciones.
import { config } from '../config.js';

const COLOR_ES = { white: 'blancas', black: 'negras' };
const THEME_ES = {
  missed_tactic: 'táctica', missed_mate: 'mates', missed_capture: 'material gratis', blunder_fix: 'corregí tus errores',
  endgame: 'finales', opening: 'apertura', time_pressure: 'decisiones con poco reloj',
};
const lc = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const trimDot = (s) => String(s || '').replace(/[.\s]+$/, '');

/** Carta del entrenador a partir del perfil (plantilla, síncrona). */
export function templateProfileLetter(profile) {
  const name = profile?.username ? `, ${profile.username}` : '';
  const n = profile?.gamesAnalyzed || 0;
  if (!n) {
    return `¡Hola${name}! Todavía no tengo partidas tuyas analizadas. Sincronizá tus partidas de chess.com y en unos minutos te armo tu primer diagnóstico: qué hacés bien, qué te está costando puntos y qué ejercicios te conviene hacer.`;
  }
  const o = profile.overview || {};
  const lines = [];
  lines.push(`¡Hola${name}! Revisé tus últimas ${n} partidas${o.avgAccuracy != null ? ` (precisión media ${String(o.avgAccuracy).replace('.', ',')}%)` : ''}: ganaste ${o.wins ?? 0}, empataste ${o.draws ?? 0} y perdiste ${o.losses ?? 0}.`);
  const s = profile.strengths || [];
  if (s.length) {
    const extra = s[1] ? ` También: ${s[1].title.replace(/:.*$/, '')} — ${lc(trimDot(s[1].detail))}.` : '';
    lines.push(`Empiezo por lo bueno. ${s[0].title}: ${lc(trimDot(s[0].detail))}.${extra} Eso es tuyo, cuidalo.`);
  } else {
    lines.push('Todavía no tengo suficientes datos para marcarte virtudes claras, pero ya las vamos a encontrar.');
  }
  const w = profile.weaknesses || [];
  if (w.length) {
    lines.push(`Ahora, lo que te está costando puntos. Lo más importante — ${w[0].title}: ${lc(trimDot(w[0].detail))}.`);
    if (w[1]) lines.push(`En segundo lugar — ${w[1].title}: ${lc(trimDot(w[1].detail))}.`);
  } else {
    lines.push('No encontré un punto débil marcado: tus errores están repartidos. La mejor forma de subir es seguir haciendo táctica y analizar cada partida.');
  }
  const plan = profile.trainingPlan || [];
  if (plan.length) {
    lines.push(`Mi plan para esta semana: ${plan.slice(0, 3).map((p, i) => `${i + 1}) ${p.focus} (ejercicios de ${THEME_ES[p.exerciseTheme] || p.exerciseTheme})`).join('; ')}.`);
  }
  lines.push('Los ejercicios salen de TUS partidas: son exactamente las posiciones donde se te escaparon puntos. Hacelos un rato cada día y vas a ver la diferencia. ¡Vamos!');
  return lines.join('\n\n');
}

/** Texto post-partida (plantilla, síncrona). */
export function templateGameText(report, analysis) {
  if (!report) return 'Ya analicé tu partida.';
  const lines = [report.headline ? `${report.headline}.` : ''];
  if (report.summary) lines.push(report.summary);
  if (report.strengths?.length) lines.push(`Lo que hiciste bien: ${report.strengths.slice(0, 2).map((x) => lc(trimDot(x))).join('; ')}.`);
  const errors = (report.keyMoments || []).filter((m) => m.kind === 'error');
  if (errors.length) {
    const key = errors.find((m) => m.classification === 'blunder') || errors[0];
    lines.push(`El momento clave: ${key.text}`);
  }
  if (report.improvements?.length) lines.push(`Para la próxima: ${lc(trimDot(report.improvements[0]))}.`);
  if (report.tips?.length) lines.push(`Consejo: ${report.tips[0]}`);
  lines.push(analysis?.result === 'loss'
    ? 'Cada derrota analizada es una lección ganada. Hacé los ejercicios de esta partida y la próxima sale mejor.'
    : '¡Buen trabajo! Repasá los momentos clave y seguí así.');
  return lines.filter(Boolean).join('\n\n');
}

function compactProfile(p) {
  return {
    username: p.username,
    gamesAnalyzed: p.gamesAnalyzed,
    overview: { wins: p.overview?.wins, draws: p.overview?.draws, losses: p.overview?.losses, avgAccuracy: p.overview?.avgAccuracy, byColor: p.overview?.byColor },
    phases: p.phases,
    timeManagement: p.timeManagement,
    strengths: (p.strengths || []).slice(0, 4).map(({ title, detail }) => ({ title, detail })),
    weaknesses: (p.weaknesses || []).slice(0, 4).map(({ title, detail, severity, recommendation }) => ({ title, detail, severity, recommendation })),
    trainingPlan: (p.trainingPlan || []).map(({ priority, focus, text }) => ({ priority, focus, text })),
  };
}

function compactGame(report, analysis) {
  return {
    result: analysis?.result, resultDetail: analysis?.resultDetail, userColor: analysis?.userColor,
    opponent: analysis?.opponent?.username, opening: analysis?.opening?.name, timeClass: analysis?.timeClass,
    headline: report?.headline, summary: report?.summary,
    keyMoments: (report?.keyMoments || []).map(({ kind, text }) => ({ kind, text })),
    strengths: report?.strengths, improvements: report?.improvements, tips: report?.tips,
  };
}

const SYSTEM = 'Sos un entrenador de ajedrez cálido, directo y motivador. Escribís en español rioplatense neutro, con tuteo ("jugaste", "fijate"). '
  + 'Usás notación algebraica en español (R, D, T, A, C). No inventes jugadas ni datos: usá solo lo que te paso. Sin títulos ni markdown, solo párrafos cortos.';

/** Llama a la API de Anthropic. Devuelve el texto o null. Nunca lanza. */
export async function askClaude(prompt, { maxTokens = 800, timeoutMs = 20000, fetchImpl = globalThis.fetch } = {}) {
  if (!config.anthropicApiKey || typeof fetchImpl !== 'function') return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'x-api-key': config.anthropicApiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: config.anthropicModel,
        max_tokens: maxTokens,
        system: SYSTEM,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const text = (data?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Carta del entrenador para el perfil. Claude si hay API key; si no (o si falla), plantilla. */
export async function narrateProfile(profile, opts = {}) {
  let fallback;
  try {
    fallback = templateProfileLetter(profile);
  } catch {
    fallback = '¡Hola! Ya analicé tus partidas. Mirá tus virtudes, tus puntos a mejorar y los ejercicios que preparé para vos.';
  }
  try {
    if (!config.anthropicApiKey || !profile?.gamesAnalyzed) return fallback;
    const prompt = `Escribí una carta breve (150-250 palabras) de entrenador para este jugador: primero sus virtudes, después sus 2-3 debilidades principales con evidencia concreta, y cerrá con el plan de entrenamiento de la semana. Datos:\n${JSON.stringify(compactProfile(profile))}`;
    return (await askClaude(prompt, opts)) || fallback;
  } catch {
    return fallback;
  }
}

/** Texto post-partida. Claude si hay API key; si no (o si falla), plantilla. */
export async function narrateGame(report, analysis, opts = {}) {
  let fallback;
  try {
    fallback = templateGameText(report, analysis);
  } catch {
    fallback = report?.headline || 'Ya analicé tu partida.';
  }
  try {
    if (!config.anthropicApiKey || !report) return fallback;
    const prompt = `Escribí un comentario post-partida breve (100-180 palabras) para el jugador: qué hizo bien, el momento clave explicado con la jugada correcta, y un consejo para la próxima. Datos:\n${JSON.stringify(compactGame(report, analysis))}`;
    return (await askClaude(prompt, opts)) || fallback;
  } catch {
    return fallback;
  }
}
