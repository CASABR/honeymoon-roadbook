# Missioni sospese (24 dicembre 2026)

La schermata Missioni mostra solo i timbri rilevati automaticamente dai dati
attualmente disponibili. I punti storici e i traguardi calcolati dal calendario
restano distinti dai riscontri automatici; nessun record preesistente viene
cancellato o convertito in una prova.

## Idee manuali, conservate ma non proposte

Il catalogo originale rimane in `src/utils/tripMissions.ts` per lo storico:
- Dieci minuti senza programma; La colonna sonora del posto; Turista in incognito;
  Cambio di regia; Souvenir da zero euro (versione libera/manuale).
- Il primo fotogramma; Titoli di coda; Un giorno, un ricordo (spunti contestuali).
- Cartolina senza foto; Tre souvenir da zero euro; Il piano B che vince;
  La sigla del viaggio; Il vostro podio improbabile.

## Idee future: sbloccare solo quando l'evidenza esiste

- Cacciatore di tramonti / Alba da esploratori: posizione affidabile e orario solare.
- Cartolina dal mondo: foto originale e presenza, condivisione LIVE opzionale.
- Fuori dai programmi: visita realmente verificata a una tappa aggiunta in viaggio.
- Doppia prospettiva: contributi distinti e prova della stessa tappa.
- Regista d’avventura: diario fotografico realmente salvato.
- Caccia al tesoro: POI raggiunto con posizione, senza deviare apposta o rischi.
- Giro del mondo a tavola: riconoscimento piatti da valutare (costi, falsi positivi).
- Timbri geografici, rarità e missioni segrete: solo con evidenza affidabile;
  nessuna promessa di premi e nessun obbligo di condivisione.

La PWA non promette GPS in background; non dedurre visite o camminate da una singola
coordinata. Aggiungere prove e assegnazioni idempotenti prima di un ledger premi.

## Progressione automatica v1

I timbri completati da riscontri positivi del server registrano un solo record
per viaggio e ID missione nella collezione settings privata, mediante transazione.
I punteggi v1 sono 5/10/20 in base alla complessità (100 punti in totale), più i
50 punti dei traguardi da calendario già esistenti: 150 è raggiungibile nei viaggi
lunghi con tutti i timbri, senza punti storici. Le soglie 0/15/40/80/150 non cambiano.
Una prova già registrata rimane acquisita; un retry, due copiloti o una modifica
dell'appunto non creano un secondo premio. Solo la ricevuta sincronizzata entra
nel livello. Il punteggio storico resta distinto e non viene rivalutato.

Questo è un registro ludico client-side con transazioni Firestore e accesso
organizzatori esistente; non è un ledger anti-frode autorevole lato server, non
vale per premi economici e non dimostra visite fisiche. Verifica e regole
server-side dedicate sono necessarie prima di qualsiasi premio o competizione.
