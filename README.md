# CelebrityMatch AI

Application web qui estime une ressemblance entre un visage fourni par l’utilisateur et les portraits de personnalités présents dans sa base de référence.

> **État du projet :** prototype en développement. La base de démonstration fournie contient actuellement trois personnalités. Les scores sont des indicateurs expérimentaux de ressemblance, pas des probabilités d’identité.

## Fonctionnalités

- Analyse d’une image ou utilisation de la caméra.
- Extraction locale de descripteurs faciaux avec face-api.js.
- Comparaison avec les descripteurs de la base `data/celebrities.json`.
- Classement des résultats par ressemblance du visage ou profil géométrique des yeux.
- Serveur Node.js avec base SQLite pour les outils d’administration et l’import de données.

## Prérequis

- Node.js 20 ou version ultérieure recommandée.
- npm.

## Installation et lancement

Depuis la racine du dépôt :

```bash
npm install
npm start
```

Ouvrir ensuite :

- Application : http://localhost:8000
- Administration : http://localhost:8000/tools/admin.html
- Préparation/validation des descripteurs : http://localhost:8000/tools/build-descriptors.html

Le serveur crée automatiquement une base SQLite locale dans `data/celebritymatch.sqlite` au premier démarrage. Cette base n’est pas incluse dans le dépôt Git : elle est propre à chaque installation et peut être reconstruite avec les outils d’import.

Pour lancer uniquement le front-end statique, sans API ni administration :

```bash
python3 -m http.server 8000
```

Puis ouvrir http://localhost:8000. La caméra nécessite `localhost` ou un site servi en HTTPS.

## Tests

```bash
npm test
npm run test:server
```

## Base de personnalités

Le fichier `data/celebrities.json` contient les données de démonstration et les descripteurs utilisés par le moteur local. Les portraits associés sont dans `data/portraits/`.

Pour enrichir la base, les outils disponibles sont :

```bash
npm run import:sparql
npm run enrich:portraits
npm run generate:descriptors
```

Pour construire une base de démonstration plafonnée à 1 000 personnalités et la rendre exploitable par le moteur :

```bash
MAX_PEOPLE=1000 npm run import:sparql
LIMIT=1000 npm run enrich:portraits
COUNT=1000 npm run generate:descriptors
```

La page Administration lance ces trois étapes à la suite, avec une cible maximale de 1 000 personnalités; elle permet aussi de mettre le traitement en pause puis de le reprendre.

Le nombre final de correspondances peut être inférieur à 1 000 : les portraits dont la licence ne peut pas être vérifiée ou qui ne permettent pas de détecter un visage sont exclus.

Ces opérations interrogent Wikidata et Wikimedia Commons et peuvent être longues. Les portraits doivent être vérifiés avant publication et leurs crédits/licences doivent être respectés. Les scripts d’import sont des outils de développement, pas une étape nécessaire pour lancer la démonstration.

## Architecture

```text
.
├── index.html
├── css/
├── js/
│   └── engines/          # détection, extraction et comparaison
├── data/
│   ├── celebrities.json  # base de démonstration
│   └── portraits/        # portraits et références locales
├── tools/                # import, administration et génération
├── tests/
├── server.mjs
└── package.json
```

## Confidentialité et limites

L’analyse du visage est effectuée dans le navigateur avec le moteur local. Le fonctionnement de la caméra dépend des autorisations du navigateur. Vérifiez le code et la configuration de déploiement avant de mettre le projet en ligne.

Une ressemblance calculée ne permet pas d’établir l’identité d’une personne. Les résultats dépendent fortement de la qualité, de l’angle, de l’éclairage et de la diversité des portraits de référence.

## Crédits

Les informations de provenance et de licence disponibles pour les portraits sont conservées dans `data/celebrities.json`. Consultez les pages sources indiquées dans ce fichier avant toute réutilisation des images.
