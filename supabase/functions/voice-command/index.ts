// =========================================================================
// REGISTRE DIARI EF — Supabase Edge Function: voice-command
// =========================================================================
// Rep un àudio gravat des de la PWA + llista anonimitzada d'alumnes i categories,
// verifica la sessió Supabase de l'usuari i usa Gemini 2.5 Flash (thinkingBudget: 0)
// per retornar accions estructurades en JSON en ~1-1,5 segons.
//
// Desplegament ràpid (Supabase Dashboard o CLI):
//   supabase secrets set GEMINI_API_KEY="LA_TEVA_CLAU_GEMINI"
//   supabase functions deploy voice-command
// =========================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const GEMINI_MODEL = Deno.env.get('GEMINI_MODEL') || 'gemini-3.5-flash-lite';
const GEMINI_FALLBACKS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3-flash', 'gemini-2.5-flash-lite'];

async function callGemini(geminiApiKey: string, model: string, parts: Array<Record<string, unknown>>, skipThinking = false) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;

  const generationConfig: Record<string, unknown> = {
    temperature: 0.1,
    responseMimeType: 'application/json',
  };
  if (!skipThinking) {
    if (/gemini-2\.5-flash/i.test(model)) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    } else if (/gemini-3(\.\d+)?-flash/i.test(model)) {
      generationConfig.thinkingConfig = { thinkingLevel: 'low' };
    }
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig,
    }),
  });
  if (!res.ok && !skipThinking && res.status === 400) {
    const cloneTxt = await res.clone().text();
    if (/thinking/i.test(cloneTxt)) {
      return callGemini(geminiApiKey, model, parts, true);
    }
  }
  return res;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Sessió no autenticada.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData?.user) {
      return new Response(JSON.stringify({ error: 'Usuari no autoritzat.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const geminiApiKey = Deno.env.get('GEMINI_API_KEY');
    if (!geminiApiKey) {
      return new Response(
        JSON.stringify({ error: 'Falta configurar GEMINI_API_KEY als secrets de Supabase.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const body = await req.json();
    const mode = body.mode || 'command'; // 'command' | 'transcribe'
    const audioBase64 = body.audioBase64 || '';
    const mimeType = body.mimeType || 'audio/webm';
    const textInput = body.textInput || '';
    const students = Array.isArray(body.students) ? body.students : [];
    const categories = Array.isArray(body.categories) ? body.categories : [];
    const language = body.language || 'ca-ES';

    if (!audioBase64 && !textInput) {
      return new Response(JSON.stringify({ error: 'No s’ha rebut cap àudio ni text.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const parts: Array<Record<string, unknown>> = [];

    if (mode === 'transcribe') {
      parts.push({
        text: `Ets un assistent per a un mestre d'Educació Física a València. Transcriu de forma neta, fidel i ben puntuada aquesta observació breu (pot estar en valencià, català, castellà o mesclats; respecta l'idioma que parla el mestre i elimina crosses com "eh", "mmm"). Respon NOMÉS amb JSON: {"transcript": "..."}.`,
      });
    } else {
      const rosterText = students.map((s: { id: string; label: string }) => `- ${s.id}: ${s.label}`).join('\n');
      const catsText = categories
        .map((c: { id: string; label: string; groupLabel: string }) => `- ${c.id} (${c.label} · ${c.groupLabel})`)
        .join('\n');

      parts.push({
        text: `Ets l'assistent de veu ultra-precís de "REGISTRE EF" per a un mestre d'Educació Física a la Comunitat Valenciana.
Escolta l'àudio (o llig el text). El mestre pot parlar en VALENCIÀ, CATALÀ, CASTELLÀ o mesclant-los, sovint al pati/gimnàs amb soroll de fons (idioma preferent de sortida: ${language === 'es-ES' ? 'castellà' : 'valencià/català, respectant l\'idioma que parla el mestre'}).

ALUMNES DE LA CLASSE ACTUAL (id: nom anonimitzat):
${rosterText || '(Cap alumne)'}

10 CATEGORIES EXACTES (tria SEMPRE el "catId" més exacte segons el significat real):
${catsText}

GUIA ESTRICTA PER A ENCERTAR LA COLUMNA:
- necesser: necesser, tovallola, sabó, higiene personal, dutxa, desodorant, canviar-se la samarreta al acabar.
- endrec: ordre personal, vestuari, motxilla, deixar roba/coses tirades, ordre a la fila.
- roba: roba esportiva, xandall, samarreta, pantaló, sabatilles esportives, calçat adequat, cordons deslligats, sabates de carrer o jeans.
- hidratacio: aigua, botella, ampolla, cantimplora, no portar aigua, hidratar-se.
- escalfament: escalfament, mobilitat, estiraments, inici de sessió, no escalfar o fer el tonto escalfant.
- normes: disciplina i normes generals: parlar/xarrar mentre el mestre explica, interrompre, no fer cas al xiulet, cridar, no escoltar, no seguir consignes, marxar sense permís.
- implicacio: participació, esforç i actitud en la tasca: desgana, no voler jugar/participar, tirar-se a terra, passar de l'activitat, o en positiu: esforçar-se molt, bona iniciativa, ajudar en classe.
- joc_net: esportivitat dins el joc: fer trampes, picar-se o enfadar-se en perdre, protestar a l'àrbitre, no saber perdre/guanyar, o en positiu: reconèixer falta, felicitar el rival.
- germanor: relació i respecte cap als companys: riure's o burlar-se d'algú, insultar, empènyer, pegar, excloure un company, barallar-se, o en positiu: animar, defendre, integrar o ajudar un company.
- material: cura i ús del material esportiu (pilotes, cons, matalassos, xarxes, aros, cordes): xutar la pilota quan no toca, maltractar o trencar material, no recollir, o en positiu: recollir o muntar material.

REGLES CRÍTIQUES:
1. Si el mestre anomena explícitament una columna, usa SEMPRE eixa columna.
2. ACTOR vs VÍCTIMA: En "Marc es riu de Pau", NOMÉS Marc rep la marca; Pau només apareix al motiu ("Es riu de Pau").
3. Un àudio pot tenir UNA o MÚLTIPLES accions.
4. Accions: "mark" ("markType": "neg"|"pos", "note": motiu breu i net sense crosses), "absence" ("absent": true|false), "unmark" ("catId").
5. Si el nom coincideix amb MÉS D'UN alumne, posa el més probable en "studentId", TOTS en "ambiguousIds" i "confidence": "low". Si no trobes alumne, deixa "studentId": "", indica "spokenName" i "confidence": "low".
6. "confidence": "high" | "medium" | "low".
7. Respon NOMÉS JSON vàlid:
{
  "transcript": "transcripció fidel",
  "actions": [
    {
      "action": "mark" | "absence" | "unmark",
      "studentId": "",
      "spokenName": "",
      "ambiguousIds": [],
      "catId": "germanor",
      "markType": "neg",
      "absent": true,
      "note": "",
      "confidence": "high"
    }
  ]
}`,
      });
    }

    if (audioBase64) {
      parts.push({
        inlineData: {
          mimeType: mimeType.split(';')[0] || 'audio/webm',
          data: audioBase64,
        },
      });
    }
    if (textInput) {
      parts.push({ text: `Ordre del mestre: "${textInput}"` });
    }

    const candidates = [GEMINI_MODEL, ...GEMINI_FALLBACKS.filter((m) => m !== GEMINI_MODEL)];
    let geminiRes: Response | null = null;
    for (const candidate of candidates) {
      geminiRes = await callGemini(geminiApiKey, candidate, parts);
      if (geminiRes.ok) break;
      if (geminiRes.status !== 404 && geminiRes.status !== 429 && geminiRes.status !== 503 && geminiRes.status !== 400) break;
    }

    if (!geminiRes || !geminiRes.ok) {
      const errText = geminiRes ? await geminiRes.text() : 'Sense resposta';
      return new Response(
        JSON.stringify({ error: `Error Gemini (${geminiRes ? geminiRes.status : 502}): ${errText.slice(0, 220)}` }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const geminiJson = await geminiRes.json();
    const rawText = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(rawText);

    return new Response(JSON.stringify(parsed), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
