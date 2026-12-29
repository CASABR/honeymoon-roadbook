# HouniGo Studio — specifica MVP (dopo l'identità 2.0)

**Stato:** proposta di prodotto, non implementata. Il ramo design è isolato dalla PWA in uso. Il formato di riferimento è Video di viaggio 1.0, già approvato. La priorità resta stabilità, coerenza grafica e accessibilità della schermata Viaggio.

## Esperienza

Una mini-app accessibile da Altro / Condividi, non una nuova voce permanente nella navigazione principale. Flusso a tre passaggi:

1. Seleziona un viaggio e un intervallo di date; mostra una lista di tappe e mezzi dedotta dall'itinerario. Correggi nomi, mezzi e tappe da mostrare, senza alterare l'itinerario.
2. Guarda un'**anteprima leggera 360p**: titolo paese dinamico, nomi uno per sosta senza ripetizioni, mezzi realistici coerenti, barra compatta con date, tipo di trasporto e progresso. Route stimate chiaramente identificate; traccia GPS reale solo se disponibile e scelta intenzionalmente. Modalità più breve e normale.
3. Esporta **720p leggero** o **1080p Full HD** in formato MP4 verticale 9:16. Niente musica imposta: l'utente può aggiungerla sul social. Ultimo secondo con crediti cartografici, secondo le licenze applicabili. Link o branding HouniGo discreto e opzionalità da definire, senza obbligare alla condivisione.

## Leggerezza (criteri inderogabili)

- Studio è lazy-loaded all'apertura. Nessuna libreria pesante, raster globale, renderer 3D o video nel bundle iniziale, nel preload o nella cache offline automatica dell'organizer o del LIVE.
- Anteprima: preferire percorso vettoriale e miniature dei soli riquadri geografici utili, animazione locale (Canvas/WebGL se supportati), o proxy video leggero. Non generare preventivamente entrambe le versioni finali.
- Se il device non supporta l'esportazione affidabile, il rendering definitivo deve avvenire in una coda separata e asincrona. Non eseguire FFmpeg dentro il processo UI o imporre di tenere aperta la PWA. Valutare oneri reali del servizio di rendering prima di attivarlo.
- Riutilizzare esportazioni immutate con hash/versione di itinerario + formato + impostazioni; evitare rendering duplicati quando si ripete una richiesta. Limiti iniziali per i tester e cancellazione dei lavori, scadenza degli artefatti, retry idempotente.
- Mostrare stima del peso e stato del rendering. Offline: se non è disponibile una preview locale, esplicitare la necessità di connessione. Non dichiarare salvataggio o sincronizzazione non verificati.

## Dati e privacy

- Autorizzazione owner/copilota verificata lato backend; ospiti del LIVE non ottengono mai dati privati o tracce perché conoscono un link. Nessuna lettura cross-trip.
- Payload minimo: date, località pubblicabili, coordinate approssimate autorizzate, tipi di mezzo. MAI documenti, codici biglietto, contatti, prezzi o altre note private. Opt-in distinto per la traccia GPS; possibilità di rimuovere luoghi sensibili e ritardare la pubblicazione.
- L'anteprima e l'export non alterano il viaggio originale. Non condividere automaticamente alcun file o URL.
- Verificare licenza delle immagini satellitari e delle strade per pubblicazione/uso commerciale, attribuzione, costo, limite di richieste e retention. L'EOX 2016 CC BY 4.0 e OpenStreetMap erano fonti della prova personale, non sono da considerare automaticamente approvate per un servizio a scala commerciale.

## Ordine di rilascio

A. Prototipo grafico 2.0 → revisione del design → applicazione incrementale ai componenti non critici e test anti-regressione.
B. Studio isolato: preview sintetica, solo un viaggio dimostrativo; misurare download, memoria, durata e costo.
C. Esportazione reale con backend, autorizzazioni e quote verificati. Beta limitata prima di una pubblicazione generale.

Nessun pagamento, servizio cloud o modifica al LIVE autorizzati da questa specifica.
