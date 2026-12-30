# Planificateur d'usine Satisfactory

Outil gratuit pour dessiner une usine Satisfactory à l'échelle, en 2D et en 3D : bâtiments, convoyeurs, tuyaux, étages, calcul des débits, génération de lignes de production, export en blueprint.

- **En ligne** : https://vreckt.github.io/satisfactory-planner/
- **Hors ligne** : menu « Exporter », puis « Télécharger le planificateur », sur le site, ou fichier `.html` de la [dernière version](https://github.com/Vreckt/satisfactory-planner/releases/latest). Un seul fichier, à ouvrir dans un navigateur récent, sans installation.

Les usines restent dans votre navigateur, rien n'est envoyé. Celles du site et celles du fichier téléchargé sont séparées : « Exporter », « Fichier de l'usine », puis « Mes usines », « Importer un fichier » les transfère. Pensez à exporter une copie : effacer les données du navigateur efface aussi les usines.

Projet de fan, sans lien avec Coffee Stain Studios. Satisfactory et ses noms appartiennent à Coffee Stain Studios. Données tirées de [satisfactory.wiki.gg](https://satisfactory.wiki.gg) et du jeu. Affichage 3D : [three.js](https://threejs.org), licence MIT, © three.js authors.

## Publier une version

Changer la version (`npm version 0.9.1 --no-git-tag-version`), enregistrer et envoyer sur `main` : le site est mis à jour. Envoyer ensuite l'étiquette `v0.9.1` : le fichier à télécharger est publié. GitHub refait la construction à partir du dépôt, donc sans les textures du jeu.

## Installation sur l'ordinateur, avec enregistrement direct des blueprints

Demande Windows, Edge et Node.js 24. Télécharger le code, puis lancer `npm install` et `npm run raccourci` dans son dossier.

Double-cliquer sur le raccourci `Planificateur Satisfactory` : le planificateur s'ouvre dans sa propre fenêtre. `lancer.bat` l'ouvre dans le navigateur. Tout reste en local.

Le raccourci affiche `dist/index.html` avec Edge, dans un profil à part : `%LOCALAPPDATA%\PlanificateurSatisfactory`, où sont aussi les usines. Il peut être copié sur le bureau, mais le dossier du projet doit rester en place ; s'il est déplacé, `npm run raccourci` recrée le raccourci. Pas de `.exe` : non signé, il est bloqué par le Contrôle intelligent des applications.

- `npm run dev` : développement ; `npm test` : tests du modèle ; `npm run build` : régénère `dist/index.html`.
- `src/catalog.ts` : éléments, dimensions, connecteurs. `src/model.ts` : tracé, collisions, édition (sans rendu). `src/view.ts` : volumes 3D. `src/main.ts` : éditeur et interface.

Dimensions issues de satisfactory.wiki.gg. Noms français : documentation du jeu. Connecteurs : relevés dans les fichiers du jeu.
Les usines du navigateur et celles du raccourci sont séparées : « Exporter », « Fichier de l'usine », puis « Mes usines », « Importer un fichier » les transfère, et permet d'en garder une copie.

## Textures du jeu

Absentes de la version publique, qui s'affiche en mode schéma. Une fois `src/game-assets.bin` généré depuis votre propre jeu, `npm run build` les intègre.

Le bouton « Textures du jeu » de la barre du haut, repris dans le menu du clic droit, passe des modèles et textures du jeu au schéma et inversement. Le choix est mémorisé. La version en ligne n'a pas ces textures : le bouton l'indique.
`python -I tools/gen-textures.py <dossier du jeu>` les relit dans le jeu installé et régénère `src/game-assets.bin`, à relancer après une mise à jour du jeu si besoin. Ces fichiers appartiennent à Coffee Stain Studios : usage personnel, ne pas les diffuser.

## Blueprints

« Blueprint du jeu », dans le menu « Exporter », enregistre une zone de l'usine dans les fichiers du jeu : choisir Mk.1 (32 m) ou Mk.2 (40 m), placer le cadre, donner un nom et choisir la partie. Ce qui dépasse du cadre est en rouge et n'est pas pris ; les fondations non plus. Recharger la partie dans le jeu pour voir le blueprint.

Il faut ouvrir l'outil par le raccourci : il lance `desktop/pont.mjs`, seul à pouvoir écrire dans le dossier du jeu. Dans un navigateur ordinaire, les deux fichiers sont téléchargés, à placer soi-même dans `%LOCALAPPDATA%\FactoryGame\Saved\SaveGames\blueprints\<partie>`.

## Débits

`src/flow.ts` calcule le régime permanent (sans rendu, testé dans `tests/flow.test.ts`) ; `src/recipes.ts` porte les recettes et la puissance.
`src/recipes.data.ts` est généré par `node tools/gen-recipes.mjs reponse.json <chemin de fr.json>` depuis les données de satisfactory.wiki.gg et les noms français fournis avec le jeu.

## Générateur

`src/generate.ts` calcule la chaîne de production puis l'implante : une rangée par étape, distributions superposées, liaisons dans des couloirs à droite. `tests/generate.test.ts` génère chaque recette et chaque produit, et exige zéro problème aux contrôles.

Dans la fenêtre, « Importer » remplace la fabrication d'un objet par une simple entrée. « Optimiser la place et les convoyeurs » (`src/compact.ts`) réunit les étapes et apports identiques, plie les longues rangées en deux, et garde la plus petite des implantations essayées qui passe les contrôles.

## Usine, étages et lignes de production

« Usine standard », en haut, crée une usine complète : choisissez un produit, ce que l'usine reçoit (matières premières, lingots ou ingrédients) et une taille. La quantité est calculée pour que les machines tournent au plus près de 100 %, sur un petit terrain au format régulier. L'usine s'ouvre à part et reste modifiable.

« Créer une usine » fixe le terrain, le nombre et la hauteur des étages. Tout se change ensuite dans « Réglages de l'usine ».

Le panneau de droite a quatre onglets : « Sélection » (s'ouvre quand on choisit un élément), « Usine », « Bilan » et « Contrôles », avec le nombre de problèmes. « Usine » liste les lignes par étage ; les actions moins courantes sont derrière « Actions » et « ⋯ ». Chacune garde ses réglages : « Modifier » ne refait que cette ligne, dans la place libre. Un composant peut venir de l'extérieur, être fabriqué sur place ou être fourni par une autre ligne, même à un autre étage : les convoyeurs et tuyaux de liaison sont alors posés automatiquement. « Tout ranger » replace toutes les lignes, « Refaire les liaisons » ne recalcule que les liaisons.

Si les ressources ou la place manquent, la production est réduite. Les éclats de charge (électrolimaces) sont en option. Les ressources arrivent et les produits partent par un conteneur, un mur ou le sol ; un passage prend beaucoup moins de place.

« Préparer », à côté de « Stocks » au rez-de-chaussée, déclare ce qui arrive dans l'usine : objet, quantité par minute, nombre de conteneurs, côté du bâtiment. Les lignes s'y servent, dans la limite de ce qui arrive, et leurs produits redescendent dans d'autres conteneurs. Si l'intérieur est encombré, une liaison peut sortir par un mur et longer la façade.

Les retouches faites à la main sur une ligne sont perdues quand elle est modifiée. « Ligne libre », dans le menu « Ajouter », crée une ligne hors de l'usine, sans réglages gardés. Les pompes nécessaires aux liaisons de liquides qui montent sont posées automatiquement sur les tuyaux verticaux ; il reste à les alimenter en électricité.

## Connecteurs

`python -I tools/ports-from-game.py <dossier du jeu>` compare les connecteurs de `src/catalog.ts` à ceux du jeu installé (lecture seule).
`tools/ports-from-saves.py` les relève aussi dans des sauvegardes, là où une ligne touche un bâtiment.
