# Punto per Punto — versione web

Il gioco originale (Director 6, 1999) riprodotto in una pagina web: i file originali in `PUNTO/`
vengono convertiti una volta sola, poi il motore JavaScript in `web/` li esegue (Lingo compreso).
Nessuna dipendenza, nessun emulatore, funziona offline.

## Giocare

```
python3 web/serve.py
```

Aprire `http://localhost:8000/` e scegliere **Clicca per iniziare** (partita) o **Scegli minigioco**.
`serve.py` è un server statico che disattiva la cache del browser, così dopo un aggiornamento gira
sempre il motore nuovo. Va bene anche qualsiasi altro server statico (ricaricando con Ctrl+Shift+R).

Salvataggi e record restano nella memoria del browser (localStorage) di quel PC.

## Rigenerare i dati (solo se cambiano i file originali)

```
python3 tools/extract.py PUNTO web/game
```

Richiede solo Python 3. `PUNTO/` non viene mai modificata.

## Note legali

I dettagli completi sono in [LICENSE](LICENSE). In sintesi:

- **Il gioco originale** — immagini, suoni, testi, video e script in `game/` — è
  *Copyright 1999, Editoriale Domus S.p.A., tutti i diritti riservati*. Le musiche originali
  sono di Edizioni Musicali Good Mood s.r.l. I crediti dell'opera ne vietano la riproduzione
  per scopi diversi dal semplice uso privato senza il consenso scritto del titolare: per
  pubblicare il gioco online serve quindi l'autorizzazione dei titolari dei diritti.
- **Il motore e gli strumenti** sono scritti da zero per questo progetto e non contengono codice
  di Macromedia/Adobe o Apple. ScummVM (GPL) e ProjectorRays (MPL) sono stati consultati come
  documentazione del formato; da ScummVM provengono solo le tabelle delle palette di sistema.
- **Marchi** (Quattroruote, FIAT, Macromedia, QuickTime, Windows e gli altri nomi citati) sono
  dei rispettivi titolari; il progetto non è affiliato né approvato da loro.
- **Dati personali**: niente viene raccolto o inviato. Salvataggi, record e modulo di
  registrazione restano nel browser; le funzioni di rete originali sono disattivate e
  "Cerca indizi" apre google.com.
- Nessuna garanzia; queste note non sono una consulenza legale.

## Strumenti per lo sviluppo

- `web/inspect.html` — sfoglia tutti i contenuti estratti (immagini, suoni, testi, script).
- `web/index.html?debug&movie=<nome>&frame=<n|etichetta>` — avvia un filmato qualsiasi con HUD
  (Maiusc+Spazio pausa, Maiusc+→ fotogramma successivo).
- `python3 tools/lingo_listing.py web/game/<nome>/movie.json` — listato leggibile degli script Lingo.
