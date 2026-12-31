# AGENTS.md — Ma cave à vin

Instructions pour l'agent de code qui reprend ce dépôt. À lire en entier avant toute modification.

## Le propriétaire

- **Yannick**. Réponds en **français** et **tutoie-le**.
- Il apprend : explique chaque changement de façon **simple et pédagogique** (quoi, pourquoi, comment tester).
- **Ne supprime ni ne modifie rien sans son accord** (fichiers, données, configuration). En cas de doute, **pose la question** au lieu de supposer.
- Il utilise l'appli au quotidien avec sa compagne (compte partagé) : **leurs données réelles sont en production**. Toute évolution doit rester compatible avec les données existantes.

## Le projet en bref

Web app mobile (installée sur un Google Pixel 8 via Chrome) pour gérer une cave à vin personnelle :

- plan de la cave en grille (actuellement « Cave des choupies », **15 lignes × 5 colonnes**, cases A1 à E15) ;
- fiches de vins, stock par case, sorties de bouteilles avec historique ;
- apogée (fenêtre de dégustation) et statut de maturité calculé ;
- conseil de service local : température et carafage explicité sur la fiche vin ;
- valeur actuelle estimée en euros pour les bouteilles de 75 cl, avec fourchette, sources et validation manuelle ;
- IA Mistral : lecture d'étiquette par photo, estimation d'apogée, accords mets-vins dans les deux sens, « Qu'est-ce qu'on boit ce soir ? », revérification d'apogée.

Créée le 15/12/2026, migrée de Claude vers Firebase + Mistral le 30/12/2026. Au 30/12/2026 : 24 vins, 29 bouteilles.

## Architecture

```
Pixel (Chrome, appli installée)
  ├── GitHub Pages  : héberge ce dépôt → https://yanikroger-cmd.github.io/ma-cave/
  ├── Firebase      : projet « ma-cave-e3f7f » — Auth e-mail/mot de passe + Firestore (europe-west9)
  └── Cloudflare Worker « ma-cave-ia » : https://ma-cave-ia.yanik-roger.workers.dev
         ├── API Mistral (chat/completions), clé stockée en secret côté Cloudflare
         └── API Tavily (recherche web pour l'enrichissement et la valorisation), clé stockée en secret côté Cloudflare
```

- **Aucun build, aucun framework, aucune dépendance npm.** Tout est dans `index.html` (HTML + CSS + JS vanilla). Garde ce principe : un seul fichier, modifiable et déployable sans outil.
- Firebase est chargé en **SDK compat 10.12.2** depuis gstatic (`firebase-app-compat`, `auth-compat`, `firestore-compat`).
- Le déploiement est automatique : **tout commit sur `main` est publié par GitHub Pages** en 1-2 minutes. Donc : travaille sur une branche, ouvre une pull request, et laisse Yannick fusionner.

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | L'application complète |
| `manifest.webmanifest`, `sw.js`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `icon-bottle.svg` | Installation comme appli (PWA), icônes classique/masque Android et source SVG. `sw.js` est volontairement minimal (pas de cache) |
| `infra/worker.js` | **Copie de référence** du code du Worker Cloudflare. Le modifier ici ne change rien en production : il faut recoller le code dans Cloudflare (Workers & Pages › ma-cave-ia › Edit code › Deploy) |
| `infra/firestore.rules` | **Copie de référence** des règles Firestore. Même principe : à recoller dans la console Firebase (Firestore › Règles › Publier) |
| `AGENTS.md` | Ce fichier |

## Données (Firestore)

Tout est rangé sous l'utilisateur connecté : `users/{uid}/…`. Les règles n'autorisent que `request.auth.uid == uid`.

- `users/{uid}/wines/{id}` — un document par vin :

```json
{
  "id": "vin2809392", "nom": "Domaine Delagrange – Les Bertins",
  "domaine": "", "appellation": "Pommard", "region": "Bourgogne", "pays": "France",
  "couleur": "rouge",            // rouge | blanc | rose | effervescent | liquoreux
  "millesime": 2017,             // nombre, ou "" si sans millésime
  "cepages": ["Pinot noir"],
  "garde": { "debut": 2023, "apogeeDebut": 2026, "apogeeFin": 2034, "fin": 2040 },
  "temperature": "16-17 °C", "accords": ["Bœuf bourguignon", "..."],
  "aromes": "", "prix": "", "notes": "",
  "photo": "data:image/jpeg;base64,...",   // vignette 320 px, facultative (< 50 Ko)
  "slots": ["1-0"],              // cases occupées, "ligne-colonne" en base 0
  "loose": 0,                    // bouteilles hors casier
  "source": "viniou", "gardeMaj": "2026-12-15",
  "valeurEstimee": {                 // facultatif, absent des anciennes fiches
    "min": 42.5, "max": 45, "devise": "EUR", "format": "75 cl",
    "date": "2026-12-31", "confiance": "faible",
    "sources": [{ "title": "Caviste exemple", "url": "https://caviste.example/vin" }],
    "remarque": ""
  }
}
```

- `users/{uid}/drunk/{id}` — une sortie de bouteille : `{ id, wineId, nom, millesime, couleur, slot, date: "AAAA-MM-JJ", ts }`
- `users/{uid}/settings/cave` — `{ name, rows, cols }`

**Règles métier**

- Case `"9-3"` = ligne 10, colonne D → affichée **D10** (lettre de colonne + numéro de ligne).
- Quantité d'un vin = `slots.length + loose`. Un vin à 0 reste en base (« Épuisés »).
- Maturité (année en cours `Y`) : `Y < debut` trop jeune · `Y < apogeeDebut` prêt · `Y ≤ apogeeFin` apogée · `Y ≤ fin` à boire vite · `Y > fin` passé · pas de dates : inconnue. Voir `stat()`.
- **Ne renomme jamais un champ existant** et ne change pas les chemins Firestore sans prévoir une migration des données de Yannick (et lui demander d'abord).
- `prix` reste le prix d’achat manuel historique : il est conservé dans les fiches et les exports, mais n’alimente plus la tuile d’accueil. Celle-ci additionne uniquement les `valeurEstimee` valides, en affichant une fourchette et le nombre de bouteilles couvertes. Les estimations ne se mettent pas à jour automatiquement.

## IA (Mistral)

- L'appli n'appelle **jamais** api.mistral.ai directement (bloqué par CORS, et la clé ne doit pas être côté client). Elle appelle le Worker avec l'en-tête **`X-Cave-Code`** (code d'accès saisi dans les réglages, gardé en `localStorage`).
- Fonction centrale : `mistralJSON(prompt, {images})` → envoie `{model, messages, response_format:{type:"json_object"}, temperature:0.2}` et renvoie l'objet JSON parsé. Les images sont passées en data URL (`image_url`).
- Modèle par défaut : `mistral-small-2603` (modifiable dans les réglages ; doit accepter les images). Un modèle déjà mémorisé dans `localStorage` est conservé.
- Les prompts sont dans `scan`, `estimate`, `pairDish`, `moreDish`, `tnGo`, `askG`. Ils exigent tous une réponse JSON ; les réponses passent par `clean()` / `cleanG()` avant usage. **Garde cette validation** : ne fais jamais confiance au JSON renvoyé par le modèle.
- Le Worker vérifie `ALLOWED_ORIGIN` (= `https://yanikroger-cmd.github.io`) et `ACCESS_CODE`, puis relaie avec `MISTRAL_API_KEY`. Ne jamais mettre de clé ou de code dans le dépôt (il est **public**).
- **Enrichissement web** : le bouton dans la fiche vin appelle `POST /enrich` sur le même relais. Le Worker recherche avec Tavily (`basic`, 5 résultats maximum), puis analyse les extraits avec `mistral-small-2603`. Il faut ajouter le secret Cloudflare `TAVILY_API_KEY` et redéployer manuellement `infra/worker.js`.
- L'enrichissement ne propose que `domaine`, `appellation`, `region`, `pays`, `cepages`, `temperature`, `accords`, `aromes` et `garde`. Il exige nom, millésime et couleur pour limiter les confusions. Chaque proposition affiche sa confiance et ses sources HTTPS ; l'apogée est décochée par défaut. Seul « Appliquer la sélection » appelle `put('wines', id, w)`, sans jamais enregistrer les sources ni modifier le stock, le prix, les notes, la photo ou l'identité du vin.
- **Validation stricte de l'apogée web** : une même source doit contenir les éléments distinctifs du nom, le millésime, la couleur et chaque année proposée. Sinon l'apogée est ignorée avec une explication. Une fenêtre globale de consommation est toujours limitée à une confiance faible.
- Les boutons distinguent « Vérifier la fiche sur le web » (sources) et « Estimer l'apogée avec Mistral » (sans web). Après une écriture confirmée, l'état local du vin est actualisé puis `detail(id)` est rouvert pour recalculer le statut et le graphique coloré.
- **Valeur actuelle estimée** : le bouton d’une fiche appelle `POST /valuation`, route séparée de `/enrich`. Le Worker recherche avec Tavily (6 résultats, contenu brut limité), puis analyse avec `mistral-small-2603`. Seule l’identité nettoyée du vin est envoyée, jamais le prix payé, les notes ou le stock. `nom` peut reprendre `domaine` si celui-ci est renseigné, mais l’appellation seule est refusée. Les erreurs `invalid_name`, `invalid_vintage` et `invalid_color` identifient le champ à corriger au lieu d’afficher un message groupé.
- Le contenu d’une même source — sans se fier à son titre — doit confirmer le producteur et, si le nom fourni la distingue, la cuvée, ainsi que le millésime, la couleur, le format 75 cl et un prix unitaire explicite en EUR. Le prix est vérifié ligne par ligne, avec le nom, le millésime et la couleur dans une fenêtre proche. Lorsqu’une offre partage sa ligne ou ses lignes voisines avec d’autres formats ou millésimes, le format et l’année les plus proches du prix doivent correspondre ; une contradiction est refusée. Une page proposant à la fois une bouteille et des cartons peut fournir le prix unitaire, tandis que le prix porté par une ligne de caisse/lot ou par un autre millésime reste refusé. Les autres contenances, devises et prix non écrits sont refusés. Si le nom ne distingue pas la cuvée, des offres de plusieurs cuvées du même producteur, millésime et couleur peuvent former une estimation large, sans demander à Yannick de rechercher la cuvée. Les erreurs `no_sources`, `ai_no_match`, `no_proposal` et `too_variable` distinguent recherche vide, source non confirmée, prix invalide et dispersion excessive.
- Le Worker calcule une fourchette approximative à partir des offres validées : marge de 25 % de chaque côté, bornes arrondies à l’euro vers l’extérieur et confiance toujours faible. Si le prix brut maximal dépasse trois fois le minimal, la route renvoie `too_variable` au lieu d’afficher un chiffre trompeur. La `remarque` existante conserve l’avertissement « cuvée non exigée / plusieurs cuvées peuvent être mélangées », sans nouveau champ Firestore. L’appli distingue cette fourchette large des offres brutes et leurs liens HTTPS, puis n’écrit `valeurEstimee` qu’après « Enregistrer l’estimation ». Les estimations déjà enregistrées restent lisibles. Pas d’estimation groupée ni d’actualisation automatique. Modifier `infra/worker.js` nécessite un recollage manuel dans Cloudflare ; `infra/firestore.rules` reste inchangé.

## Conventions de code

- JS dans un bloc `{ … }` en fin de `<body>`. Helpers : `$` (querySelector), `esc()` (échappement HTML), `uid()` (identifiant, **attention** : la variable de l'utilisateur connecté s'appelle `me`, pas `uid`).
- **Toute valeur issue des données ou de l'IA passe par `esc()`** avant d'entrer dans du HTML.
- Interface en **français**, tutoiement, termes simples. Pas d'`alert/confirm/prompt` : utiliser les feuilles (`openSheet`) et le bandeau (`toast`, avec bouton Annuler si l'action est réversible).
- Clics gérés par délégation : attribut `data-act="…"` + branche dans le gestionnaire `click` global.
- Design : carnet de dégustation épuré, cobalt `#245A9C` sur fond sable `#F7F3EA`, accents `#8A5A14`, Newsreader (titres) + IBM Plex Sans (textes) ; thème clair et sombre via `light-dark()` ; cibles tactiles ≥ 44 px ; tout doit tenir sur un écran de 360 px.
- **Carte apogée** : la frise commence au millésime (ou à `debut` si le millésime est absent), montre un repère « Aujourd’hui » et les phases Trop jeune / Prêt à boire / Apogée / Déclin avec une explication texte. Aucune `dateAchat` n’est ajoutée. Les phases de largeur nulle sont masquées ; des dates manquantes ou incohérentes affichent un message de vérification au lieu du graphique.
- **Conseil de service** : `serviceGuide(w)` utilise uniquement les champs existants `couleur`, `cepages`, `millesime`, `garde` et `stat(w)`. La carte suit la carte apogée et reprend la température, sans ligne « Service » dupliquée. Le bouton ouvre une explication avec verdict, raison, étapes, définitions et sources HTTPS statiques. Aucune durée n’est proposée si le millésime est absent/futur ou si le cépage est inconnu. Un vin passé invite à goûter avec prudence ; bulles, blanc, rosé et liquoreux n’ont pas de carafe par défaut ; un rouge de 10 ans ou plus se goûte d’abord. Pour les rouges plus jeunes : cépage puissant ≤ 5 ans = carafe conseillée 60–120 min, puissant de 6–9 ans = à goûter puis 30–60 min si besoin, léger = 20–30 min, intermédiaire = 30–60 min. Les cépages puissants priment dans un assemblage. Ce sont des repères, pas un minuteur automatique : la première gorgée décide. Aucun appel réseau automatique, IA/Tavily, écriture Firestore, nouveau champ ou modification du Worker.
- Écritures : `put(col, id, data)` / `del(col, id)` (chemins relatifs à l'utilisateur), toujours via `safe()` pour afficher les erreurs.

## Comment tester une modification

1. Lancer un serveur local à la racine (`python3 -m http.server`) et ouvrir `http://localhost:8000` (ajouter `localhost` aux domaines autorisés de Firebase si besoin, ou tester sur la pull request publiée).
2. Parcours à vérifier avant chaque PR : connexion · accueil · grille · ajout d'une bouteille (avec « Placer ») · « J'ouvre une bouteille » + Annuler · Déplacer (case vide et échange) · Accords · « Ce soir » · Réglages (sauvegarde téléchargée).
3. Vérifier l'affichage à 360 px de large et en thème sombre.
4. Décrire dans la PR, en français simple, ce qui change et comment Yannick peut le tester sur son téléphone.

## Idées d'évolution déjà discutées (non faites)

- Noter une bouteille bue (note /5 + commentaire) dans l'historique.
- Liste de rachat : vins aimés et épuisés.
- Statistiques : couleurs, régions, bouteilles bues par mois.
- Export Excel/CSV depuis l'appli.
- Compléter les fiches importées : cépage d'Henri Ehrhart, type de la Cuvée des Anges (sec/moelleux/pétillant), Marsala à passer en « liquoreux ».
