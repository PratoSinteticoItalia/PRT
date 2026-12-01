// Dati FINTI della pagina di prova «Rotoli con QR» (/prova-rotoli, dic 2026).
// Non hanno niente a che fare con l'inventario vero: servono solo a mostrare
// come funzionerebbero carico per campata, etichette ai residui e conta.
// Bobine intere = stock/* (quantità per campata, senza etichetta);
// residui = pieces/* (con codice QR); residui da etichettare = pending/*.
export const PROVA_ROTOLI_SEED = Object.freeze({
 "stock/tasso40mm-200x2500-A1-1": {
  "key": "tasso40mm-200x2500-A1-1",
  "product": "Tasso 40 mm",
  "w": 2,
  "l": 25,
  "loc": "A1-1",
  "qty": 12,
  "history": [
   {
    "at": 1794472200000,
    "text": "Carico 12/11/2026 (container MSKU 4410227): +12 bobine",
    "by": null
   }
  ]
 },
 "stock/cipresso-200x2500-A1-3": {
  "key": "cipresso-200x2500-A1-3",
  "product": "Cipresso",
  "w": 2,
  "l": 25,
  "loc": "A1-3",
  "qty": 8,
  "history": [
   {
    "at": 1794472200000,
    "text": "Carico 12/11/2026 (container MSKU 4410227): +8 bobine",
    "by": null
   }
  ]
 },
 "stock/cedro-200x2500-A2-1": {
  "key": "cedro-200x2500-A2-1",
  "product": "Cedro",
  "w": 2,
  "l": 25,
  "loc": "A2-1",
  "qty": 10,
  "history": [
   {
    "at": 1794472200000,
    "text": "Carico 12/11/2026 (container MSKU 4410227): +10 bobine",
    "by": null
   }
  ]
 },
 "stock/palma40mm-200x2500-A2-2": {
  "key": "palma40mm-200x2500-A2-2",
  "product": "Palma 40 mm",
  "w": 2,
  "l": 25,
  "loc": "A2-2",
  "qty": 9,
  "history": [
   {
    "at": 1795166100000,
    "text": "Carico 20/11/2026 (container TGHU 8812045): +9 bobine",
    "by": null
   }
  ]
 },
 "stock/rovere-400x2500-A3-1": {
  "key": "rovere-400x2500-A3-1",
  "product": "Rovere",
  "w": 4,
  "l": 25,
  "loc": "A3-1",
  "qty": 4,
  "history": [
   {
    "at": 1795166100000,
    "text": "Carico 20/11/2026 (container TGHU 8812045): +4 bobine",
    "by": null
   }
  ]
 },
 "stock/betulla30mm-200x2500-A3-2": {
  "key": "betulla30mm-200x2500-A3-2",
  "product": "Betulla 30 mm",
  "w": 2,
  "l": 25,
  "loc": "A3-2",
  "qty": 6,
  "history": [
   {
    "at": 1795166100000,
    "text": "Carico 20/11/2026 (container TGHU 8812045): +6 bobine",
    "by": null
   }
  ]
 },
 "stock/ginepro-200x2500-B2-2": {
  "key": "ginepro-200x2500-B2-2",
  "product": "Ginepro",
  "w": 2,
  "l": 25,
  "loc": "B2-2",
  "qty": 5,
  "history": [
   {
    "at": 1795166100000,
    "text": "Carico 20/11/2026 (container TGHU 8812045): +5 bobine",
    "by": null
   }
  ]
 },
 "pieces/R0103": {
  "code": "R0103",
  "product": "Tasso 40 mm",
  "kind": "residuo",
  "state": "disponibile",
  "w": 2,
  "l": 11.5,
  "loc": "A1-2",
  "order": "",
  "createdAt": 1795862400000,
  "lastSeen": null,
  "missing": false,
  "history": [
   {
    "at": 1795862400000,
    "text": "Taglio 2 × 13,5 m per #2768 da una bobina intera di A1-1: resta 2 × 11,5 m",
    "by": null
   },
   {
    "at": 1795862700000,
    "text": "Etichetta R0103 attaccata",
    "by": null
   },
   {
    "at": 1795863000000,
    "text": "Spostato da A1-1 a A1-2",
    "by": null
   }
  ]
 },
 "pieces/R0104": {
  "code": "R0104",
  "product": "Tasso 40 mm",
  "kind": "residuo",
  "state": "disponibile",
  "w": 2,
  "l": 9,
  "loc": "B2-1",
  "order": "",
  "createdAt": 1793974800000,
  "lastSeen": null,
  "missing": false,
  "history": [
   {
    "at": 1793974800000,
    "text": "Taglio 2 × 10 m per #2731 da una bobina intera: resta 2 × 15 m",
    "by": null
   },
   {
    "at": 1793975100000,
    "text": "Etichetta R0104 attaccata",
    "by": null
   },
   {
    "at": 1796055600000,
    "text": "Taglio 2 × 6 m per #2788 · Colella. Sul tubo resta 2 × 9 m, stessa etichetta",
    "by": null
   }
  ]
 },
 "pieces/R0106": {
  "code": "R0106",
  "product": "Cedro",
  "kind": "residuo",
  "state": "disponibile",
  "w": 2,
  "l": 6.5,
  "loc": "B2-1",
  "order": "",
  "createdAt": 1794647100000,
  "lastSeen": null,
  "missing": false,
  "history": [
   {
    "at": 1794647100000,
    "text": "Taglio 2 × 18,5 m per #2744 da una bobina intera: resta 2 × 6,5 m",
    "by": null
   },
   {
    "at": 1794647280000,
    "text": "Etichetta R0106 attaccata",
    "by": null
   }
  ]
 },
 "pieces/R0108": {
  "code": "R0108",
  "product": "Rovere",
  "kind": "residuo",
  "state": "disponibile",
  "w": 4,
  "l": 7,
  "loc": "B1-1",
  "order": "",
  "createdAt": 1793347800000,
  "lastSeen": null,
  "missing": false,
  "history": [
   {
    "at": 1793347800000,
    "text": "Residuo già in magazzino (biglietto scritto a mano): registrato con l'etichetta R0108",
    "by": null
   }
  ]
 },
 "pieces/R0110": {
  "code": "R0110",
  "product": "Palma 40 mm",
  "kind": "residuo",
  "state": "disponibile",
  "w": 2,
  "l": 3.5,
  "loc": "B1-2",
  "order": "",
  "createdAt": 1795275000000,
  "lastSeen": null,
  "missing": false,
  "history": [
   {
    "at": 1795275000000,
    "text": "Taglio 2 × 21,5 m per #2760 da una bobina intera: resta 2 × 3,5 m",
    "by": null
   },
   {
    "at": 1795275120000,
    "text": "Etichetta R0110 attaccata",
    "by": null
   }
  ]
 },
 "pieces/R0111": {
  "code": "R0111",
  "product": "Betulla 30 mm",
  "kind": "residuo",
  "state": "disponibile",
  "w": 2,
  "l": 24,
  "loc": "A3-2",
  "order": "",
  "createdAt": 1795777200000,
  "lastSeen": null,
  "missing": false,
  "history": [
   {
    "at": 1795777200000,
    "text": "Taglio 2 × 1 m (campione) da una bobina intera: resta 2 × 24 m",
    "by": null
   },
   {
    "at": 1795777320000,
    "text": "Etichetta R0111 attaccata",
    "by": null
   }
  ]
 },
 "pieces/R0112": {
  "code": "R0112",
  "product": "Ginepro",
  "kind": "residuo",
  "state": "disponibile",
  "w": 2,
  "l": 11.5,
  "loc": "B2-2",
  "order": "",
  "createdAt": 1795855200000,
  "lastSeen": null,
  "missing": false,
  "history": [
   {
    "at": 1795855200000,
    "text": "Taglio 2 × 13,5 m per #2768 da una bobina intera: resta 2 × 11,5 m",
    "by": null
   },
   {
    "at": 1795855320000,
    "text": "Etichetta R0112 attaccata",
    "by": null
   }
  ]
 },
 "pieces/R0113": {
  "code": "R0113",
  "product": "Ginepro",
  "kind": "residuo",
  "state": "disponibile",
  "w": 1,
  "l": 11.5,
  "loc": "B2-2",
  "order": "",
  "createdAt": 1795855800000,
  "lastSeen": null,
  "missing": false,
  "history": [
   {
    "at": 1795855800000,
    "text": "Ricavato da R0112 (striscia in larghezza): 1 × 11,5 m",
    "by": null
   },
   {
    "at": 1795855920000,
    "text": "Etichetta R0113 attaccata",
    "by": null
   }
  ]
 },
 "pieces/R0116": {
  "code": "R0116",
  "product": "Abete",
  "kind": "residuo",
  "state": "disponibile",
  "w": 2,
  "l": 2.2,
  "loc": "terra",
  "order": "",
  "createdAt": 1794315600000,
  "lastSeen": null,
  "missing": false,
  "history": [
   {
    "at": 1794315600000,
    "text": "Residuo già in magazzino (biglietto scritto a mano): registrato con l'etichetta R0116",
    "by": null
   }
  ]
 },
 "pending/Pdemo1": {
  "id": "Pdemo1",
  "product": "Tasso 40 mm",
  "w": 2,
  "l": 17,
  "loc": "A1-1",
  "createdAt": 1796110800000,
  "history": [
   {
    "at": 1796110800000,
    "text": "Residuo del taglio 2 × 8 m per #2785 · Martino, da una bobina intera di A1-1",
    "by": null
   }
  ]
 },
 "orders/2788": {
  "num": "2788",
  "client": "Colella",
  "city": "Bari",
  "product": "Tasso 40 mm",
  "w": 2,
  "l": 6,
  "status": "impegnato",
  "pick": {
   "src": "R0104",
   "l": 6,
   "whole": false
  }
 },
 "orders/2791": {
  "num": "2791",
  "client": "Rossi",
  "city": "Lecce",
  "product": "Tasso 40 mm",
  "w": 2,
  "l": 8,
  "status": "da-preparare",
  "pick": null
 },
 "orders/2794": {
  "num": "2794",
  "client": "Bianchi",
  "city": "Taranto",
  "product": "Cedro",
  "w": 2,
  "l": 12,
  "status": "da-preparare",
  "pick": null
 },
 "orders/2796": {
  "num": "2796",
  "client": "Greco",
  "city": "Brindisi",
  "product": "Palma 40 mm",
  "w": 2,
  "l": 3,
  "status": "da-preparare",
  "pick": null
 },
 "meta/seq": {
  "next": 138
 },
 "meta/count": {
  "open": false,
  "seen": {},
  "seenPos": {},
  "visited": {},
  "stockOk": {},
  "here": "",
  "startedAt": null,
  "closedAt": null,
  "lastResult": null
 }
});
