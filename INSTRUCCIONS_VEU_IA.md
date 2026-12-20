# Assistent de Veu IA · REGISTRE EF

L'aplicació inclou un **motor d'ordres per veu** pensat per al dia a dia al pati o gimnàs (sense haver d'escriure ni buscar caselles). Funciona de tres maneres:

---

## 1. Mode Local gratuït (ja actiu per defecte)
No requereix configurar res. Prem **«Ordre per veu»** a la part inferior de la fulla diària (o **«Dictar àudio»** dins de qualsevol punt roig/verd) i parla normalment:
* *"Marc es riu de Pau"* → marca punt roig a Marc en **GERMANOR** amb el motiu.
* *"Falten Hugo i Lucía"* → marca tots dos com a absents.
* *"A Sofia posa-li un verd en implicació perquè ha ajudat a recollir"* → marca punt verd a Sofia en **IMPLICACIÓ** amb el motiu.
* *"Pau nivell 4 en desplaçaments"* → valora Pràctica Motriu.

---

## 2. Mode IA Multimodal directe (Gemini 2.5 Flash — recomanat en 1 minut)
Si vols la màxima precisió amb soroll de pati, mesclant valencià i castellà, **i cua d'àudios sense cobertura** (si perds WiFi/4G, l'àudio es guarda al mòbil i es processa en recuperar connexió):

1. Entra a [Google AI Studio](https://aistudio.google.com/apikey) i crea una **API Key** de Gemini.
2. A REGISTRE EF, obri **⚙ → Assistent de Veu**.
3. Enganxa la clau en **«Clau API de Google AI Studio / Gemini»** (es guarda **només** en el teu dispositiu, mai es puja a GitHub ni a Supabase) i prem **Guardar**.

> **Privacitat (RGPD):** L'app anonimitza automàticament la llista abans d'enviar-la a la IA (només envia nom de pila + inicial de cognom i un ID intern, sense cognoms complets ni nom del centre). Per a ús professional al centre, es recomana activar la facturació de pagament a Google AI Studio (el cost per a un mestre ronda uns cèntims al mes i Google no usa les dades d'API de pagament per entrenar models).

---

## 3. Mode Servidor Privat (Supabase Edge Function — opcional)
Si prefereixes guardar la clau de Gemini al teu propi projecte de Supabase (per no haver d'introduir-la en cada dispositiu):

1. Ja tens la funció preparada a `supabase/functions/voice-command/index.ts`.
2. Des del teu terminal amb Supabase CLI (o des de **Supabase Dashboard → Edge Functions → Create a new function** anomenada `voice-command`):
   ```bash
   supabase secrets set GEMINI_API_KEY="LA_TEVA_CLAU_GEMINI"
   supabase functions deploy voice-command
   ```
3. A REGISTRE EF, obri **⚙ → Assistent de Veu** i selecciona **«Supabase Edge Function»**.
