# HouniGo — direzione 2.0, prototipo isolato
Aprire index.html. Nessuna libreria, nessuna richiesta di rete, nessun accesso o modifica di dati reali: contenuti di viaggio fittizi, navigazione dimostrativa, esempi di reazione e stato prezzo. Il selettore nero in alto è solo uno strumento di revisione del concept, non un componente dell'app.
- Identità: “passaporto editoriale”, un'app utile ma evocativa. Logo esistente, inchiostro petrolio #172e35 / #164c4c, avorio #f8f5ed, corallo #f16e5b, oro #e4b85e. Motivi di rotta, timbri e vignette originali SVG; evitare emoji decorative, gradienti generici e texture pesanti.
- Viaggio: calendario aderente alla vista, rotta condensata, programma prima degli strumenti; categorie riconoscibili tramite vignetta, etichetta e colore, prezzo visibile; navigazione stabile in fondo.
- LIVE: impaginazione editoriale con titolo, copertina, diario e invito discreto a creare un viaggio; nessuna informazione privata nel concept.
- Onboarding: una promessa chiara, accesso Google e percorso dimostrativo; evitare passaggi superflui.
- Studio: concept separato, anteprima 360p ed esportazioni 720p/1080p. Non implementa un encoder, download o un servizio video. Consultare STUDIO_MVP.md per l'architettura.
- Sviluppo successivo: integrare i token e le icone in componenti riutilizzabili, misurare caricamento e accessibilità su dispositivi reali, adottare progressivamente sul branch dedicato; nessun cambio schema o deploy implicito. Rispettare Reduce Motion e verificare contrasto/touch target nel prodotto reale.

## Vincolo 2.0: parità funzionale con 1.7.79
Il concept alpha.1 è una dimostrazione di stile, NON una specifica di riduzione delle funzionalità. La 2.0 deve partire dai componenti effettivi della versione stabile, applicando token/icone/gerarchia visiva senza riscrivere il flusso o rimuovere azioni. Prima di ogni integrazione, inventariare gli elementi e i rispettivi gestori della schermata corrente; confrontare prima/dopo su mobile e tablet, anche con itinerario popolato, offline e giorni futuri.

Checklist minima Viaggio (non esaustiva):
- Giorno corrente e auto-focus; calendario e swipe giornate, avvio dall'inizio per giorni diversi da oggi; barra ancorata e caricamento rapido.
- Intestazione, progressione, rotta apribile e modificabile, eventuali orari effettivi, scadenze, note, aggiunta rapida e accesso missioni.
- Tutte le categorie e sottocategorie, card complete con azioni front/back, allegati, biglietti, stato prezzo e annullamento/rimborso; mantenere semantica dei prezzi e dei dati.
- Sezioni di riepilogo, spese del giorno modificabili, documenti, SOS, alloggi, prossima giornata in carosello, informazioni condizionali e stato di sincronizzazione.
- Navigazione, accessibilità, azioni per Owner/Copilota e permessi; non introdurre dati privati nei viaggi generici.
- Non nascondere una funzione essenziale per ottenere una schermata più elegante: usare gerarchia, raggruppamento e disclosure soltanto quando il controllo rimane raggiungibile come prima.

Gate: nessun merge o deploy finché la matrice di parità non è completa, la suite esistente passa e i percorsi interattivi reali (non il solo mock) sono testati. La 1.7.79 resta la baseline di riferimento.
