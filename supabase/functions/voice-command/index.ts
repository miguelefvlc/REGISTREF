// =========================================================================
// REGISTRE DIARI EF — Supabase Edge Function: voice-command
// =========================================================================
// Rep un àudio gravat des de la PWA + llista anonimitzada d'alumnes i categories,
// verifica la sessió Supabase de l'usuari i usa Gemini 2.5 Flash (multimodal)
// per retornar accions estructurades en JSON.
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

const GEMINI_MODEL = Deno.env.get('GEMINI_MODEL') || 'gemini-2.5-flash';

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
    const practiceItems = Array.isArray(body.practiceItems) ? body.practiceItems : [];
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
        text: `Ets un assistent per a un mestre d'Educació Física. Transcriu de forma clara, fidel i ben puntuada el següent àudio d'observació de classe (pot estar en valencià/català o castellà, idioma preferent: ${language}). Respon NOMÉS amb un JSON: {"transcript": "..."}.`,
      });
    } else {
      const rosterText = students.map((s: { id: string; label: string }) => `- ${s.id}: ${s.label}`).join('\n');
      const catsText = categories
        .map((c: { id: string; label: string; groupLabel: string }) => `- ${c.id} (${c.label} - ${c.groupLabel})`)
        .join('\n');
      const practiceText = practiceItems.length
        ? practiceItems.map((p: { id: string; title: string }) => `- ${p.id}: ${p.title}`).join('\n')
        : '(Cap ítem de pràctica motriu creat encara)';

      parts.push({
        text: `Ets l'assistent de veu intel·ligent de l'app "REGISTRE EF" d'un professor d'Educació Física.
Escolta l'àudio (o llig el text) del mestre parlant durant la classe (pot parlar en valencià/català, castellà o mesclant-los, i pot haver-hi soroll de fons) i transforma el que diu en ordres estructurades JSON.

LLISTAT D'ALUMNES DE LA CLASSE ACTUAL (id: nom anonimitzat):
${rosterText || '(Cap alumne)'}

CATEGORIES DE CONDUCTA (id):
${catsText}
Guia ràpida de categories:
- necesser: necesser, tovallola, sabó, higiene
- endrec: ordre, vestuari, fila, guardar coses personals
- roba: roba esportiva, samarreta, sabatilles, calçat
- hidratacio: aigua, botella, cantimplora, hidratació
- escalfament: escalfament, estiraments, inici sessió
- normes: normes, regles, xiulet, parlar quan explica el mestre, interrupcions, comportament general
- implicacio: implicació, esforç, participació, desgana, ajudar, iniciativa positiva
- joc_net: joc net, trampes, saber perdre/guanyar, esportivitat
- germanor: companyonia, respecte als companys, riure's d'algú, burlar-se, insultar, empènyer, ajudar un company
- material: material esportiu, pilotes, cons, matalassos, recollir o maltractar material

ÍTEMS DE PRÀCTICA MOTRIU DEL TRIMESTRE:
${practiceText}

REGLES ESTRICTES:
1. Un mateix àudio pot contenir UNA o MÚLTIPLES accions (ex: dues absències + un punt roig + un punt verd).
2. Tipus d'accions possibles en l'array "actions":
   - "mark": marcar conducta negativa ("markType": "neg", punt roig) o positiva ("markType": "pos", punt verd).
     - Si el mestre descriu una incidència o conducta negativa (ex: "X es riu d'Y", "X no porta aigua"), és "markType": "neg".
     - Si descriu un elogi, ajuda o conducta positiva (ex: "X ha ajudat a recollir", "punt verd a X"), és "markType": "pos".
     - "note": escriu un motiu breu, clar i natural en el mateix idioma que parla el mestre (ex: "Es riu de Pau durant el joc").
     - Dedueix automàticament la millor categoria ("catId") encara que el mestre no diga el nom de la columna.
   - "absence": marcar alumne absent ("absent": true) o present ("absent": false).
   - "unmark": llevar una marca d'una categoria ("catId").
   - "practice": valorar un alumne en Pràctica Motriu amb "level" del 1 al 4 (1=Inicial, 2=En procés, 3=Avançat, 4=Consolidat), "practiceItemId" (o el més paregut de la llista) i "note" opcional.
3. Si el nom que diu el mestre coincideix amb MÉS D'UN alumne del llistat (ex: dos "Marc"), posa el més probable en "studentId" i afegeix TOTS els ids candidats en "ambiguousIds".
4. Si no trobes cap alumne coincident, deixa "studentId": "" i indica el nom escoltat en "spokenName".
5. Respon ÚNICAMENT amb JSON vàlid seguint aquesta estructura exacta:
{
  "transcript": "transcripció fidel del que s'ha escoltat",
  "actions": [
    {
      "action": "mark" | "absence" | "unmark" | "practice",
      "studentId": "id_alumne_o_buit",
      "spokenName": "nom escoltat",
      "ambiguousIds": [],
      "catId": "id_categoria_si_aplica",
      "markType": "neg" | "pos",
      "absent": true,
      "practiceItemId": "id_item_si_aplica",
      "level": 4,
      "note": "motiu breu i clar"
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

    const geminiEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      GEMINI_MODEL
    )}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;

    const geminiRes = await fetch(geminiEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      return new Response(
        JSON.stringify({ error: `Error Gemini (${geminiRes.status}): ${errText.slice(0, 220)}` }),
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
