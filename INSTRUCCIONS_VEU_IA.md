# Assistent de Veu IA · REGISTRE EF

L'aplicació inclou un **motor d'ordres per veu** pensat per al dia a dia al pati o gimnàs (sense haver d'escriure ni buscar caselles). Funciona de tres maneres:

---

## 1. Mode Gemini IA directe amb el teu compte de Google (Recomanat · 0 € · ~1–1,5s)
És l'opció més ràpida i fiable: escolta directament la teva veu (en **valencià, català o castellà**, fins i tot mesclats i amb soroll de pati), coneix la llista anonimitzada dels alumnes del grup, encerta la columna exacta entre les 10 i redacta el motiu net. A més, **s'atura i envia automàticament en callar (1,4s)** i guarda cua offline si perds cobertura.

1. Entra a [Google AI Studio](https://aistudio.google.com/apikey) amb **el teu compte de Google de sempre**.
2. Prem **«Create API key»** (2 clics, **sense targeta** al nivell gratuït).
3. A REGISTRE EF, obri **⚙ → Assistent de Veu**, enganxa la clau (`AIzaSy...`) i prem **«Provar clau»** (es valida i guarda automàticament **només** en el teu dispositiu; mai es puja a GitHub ni a Supabase).

> **Privacitat (RGPD):** L'app anonimitza automàticament la llista abans d'enviar-la a la IA (només envia nom de pila + inicial de cognom i un ID intern, sense cognoms complets ni nom del centre). En el nivell gratuït Google pot usar les peticions per millorar els seus models; si vols privacitat comercial estricta sense entrenament, activar la facturació de pagament a Google AI Studio costa uns cèntims al mes per a un docent.

---

## 2. Mode Local gratuït (sense clau API — pla B del navegador)
Actiu per defecte si encara no has posat clau de Gemini. Prem **«Ordre per veu»** i parla una frase clara:
* *"Marc es riu de Pau"* → marca punt roig a Marc en **GERMANOR** amb el motiu.
* *"Falten Hugo i Lucía"* → marca tots dos com a absents.
* *"A Sofia posa-li un verd en implicació perquè ha ajudat a recollir"* → marca punt verd a Sofia en **IMPLICACIÓ** amb el motiu.

> **Consell en Mode Local:** a **⚙ → Assistent de Veu** tria l'idioma en què dictes (`Valencià / Català` o `Castellà`), ja que el reconeixement del navegador depèn d'eixe selector.

---

## 3. Mode Servidor Privat (Supabase Edge Function — opcional)
Si prefereixes guardar la clau de Gemini una sola vegada al teu propi projecte de Supabase (per no haver d'introduir-la en cada dispositiu):

1. Ja tens la funció preparada i optimitzada (`gemini-3.5-flash-lite` amb fallback automàtic) a `supabase/functions/voice-command/index.ts`.
2. Des del teu terminal amb Supabase CLI (o des de **Supabase Dashboard → Edge Functions → voice-command**):
   ```bash
   supabase secrets set GEMINI_API_KEY="LA_TEVA_CLAU_GEMINI"
   supabase functions deploy voice-command
   ```
3. A REGISTRE EF, obri **⚙ → Assistent de Veu** i selecciona **«Supabase Edge Function»**.
