# Planificateur d'usine Satisfactory

Outil personnel, hors ligne, pour dessiner une usine Satisfactory à l'échelle en 2D et 3D : bâtiments, convoyeurs, tuyaux, stockages, calcul des débits, génération de lignes de production.
L'utilisateur parle français : répondre en français. Interface, commentaires et tests sont aussi en français.

## Commandes

- `npm run dev` : serveur de développement, port 5173 (configuration `planner` dans `.claude/launch.json`).
- `npm test` : tous les tests (lanceur intégré de Node 24, qui lit le TypeScript directement). Un seul fichier : `node --test tests/model.test.ts`.
- `npx tsc --noEmit` : types, sur `src` seulement.
- `npm run build` : types puis `dist/index.html`, un fichier unique qui s'ouvre sans serveur.
- `npm run raccourci` : build puis recrée `Planificateur Satisfactory.lnk`.

**Après toute modification de `src/` ou `index.html`, lancer `npm run build`** : l'utilisateur ouvre `dist/index.html` par le raccourci, pas le serveur de développement.

## Publication

- Dépôt **public** `Vreckt/satisfactory-planner`, site https://vreckt.github.io/satisfactory-planner/. `.github/workflows/publier.yml` : un envoi sur `main` met le site à jour, une étiquette `vX.Y.Z` publie le fichier à télécharger.
- La version vient de `package.json` (`__APP_VERSION__`, affichée dans la barre du haut).
- **Ne jamais publier `src/game-assets.bin`, ni un `dist/index.html` construit ici** : ils contiennent des modèles et textures de Coffee Stain Studios. Le fichier est ignoré par git ; sans lui, `hasAssets` est faux et le bouton « Textures du jeu » explique pourquoi elles manquent (ne pas le masquer). Le fichier à télécharger est construit par GitHub, jamais en local.
- Validations faites avec l'adresse anonyme de GitHub (réglage git local au dépôt).

## Architecture

TypeScript strict, three.js, Vite. Aucun framework d'interface. Imports avec l'extension `.ts` (nécessaire aux tests).

| Fichier | Rôle |
|---|---|
| `src/catalog.ts` | Bâtiments, lignes, dimensions, connecteurs (`MEASURED`) |
| `src/model.ts` | Plan, tracé des lignes (`route`), contrôles (`analyse`), copie/transformation, lecture d'un plan (`parsePlan`) |
| `src/recipes.ts` | Recettes, puissance, cadence, pureté |
| `src/recipes.data.ts` | **Généré** par `tools/gen-recipes.mjs`, ne pas modifier à la main |
| `src/flow.ts` | Débits en régime permanent (`analyseFlow`) |
| `src/generate.ts` | Chaîne de production (`planChain`) puis implantation (`generate`) |
| `src/compact.ts` | Option « Optimiser » : étapes communes (`share`), implantations resserrées (`layouts`) |
| `src/factory.ts` | Implantation d'une ligne : plusieurs produits, ressources limitées, dans un rectangle donné (`planFactory`) |
| `src/workshop.ts` | Usine : ajoute, modifie, déplace ou retire des lignes (`rebuild`, plan et `Change` → nouveau plan) |
| `src/stocks.ts` | Conteneurs du rez-de-chaussée : arrivages et produits (`attach`, `lay`, `layMade`) |
| `src/links.ts` | Liaisons entre lignes, stocks et étages (`relink`, `unlink`) |
| `src/maze.ts` | Recherche de chemin horizontale pour les liaisons (A*) |
| `src/pumps.ts` | Pression des liquides et pompes des liaisons (`placePumps`, `dryPipes`) |
| `src/standard.ts` | Usine standard : tailles d'un produit (`sizesOf`), puis usine complète dans un plan neuf (`standardPlan`) |
| `src/factory.worker.ts` | Lance `rebuild` ou `standardPlan` en tâche de fond (`answerJob`) |
| `src/builder.ts` | Outils communs aux deux implantations |
| `src/view.ts` | Volumes 3D et étiquettes ; modèles du jeu si « Textures du jeu » est actif, sinon schéma |
| `src/assets.ts` | Lecture de `game-assets.bin` : modèles, textures, matériaux |
| `src/game-assets.bin` | **Généré** par `tools/gen-textures.py` (6 Mo, intégré à `dist/index.html`) |
| `src/blueprint.ts` | Zone du plan vers fichiers de blueprint du jeu (`zoneOf`, `makeBlueprint`, `packBlueprint`) |
| `src/blueprint.data.ts` | **Généré** par `tools/gen-blueprint.py` : classes, recettes, coûts, composants du jeu |
| `desktop/pont.mjs` | Lancé par le raccourci : ouvre Edge et écrit les blueprints dans le dossier du jeu |
| `src/main.ts` | Éditeur, souris, panneaux, sauvegarde, fenêtre du générateur |

Tout sauf `view.ts`, `assets.ts` et `main.ts` est sans rendu ni DOM, donc testable dans Node. La 2D et la 3D sont la même scène vue par deux caméras.

## Conventions à respecter

- Mètres. `x` à droite, `z` vers le bas en vue 2D, `y` en hauteur. `r` = quarts de tour horaires : `r=1` envoie `(x, z)` sur `(-z, x)`.
- Bâtiment non tourné : entrées à l'arrière (`-z`), sorties à l'avant (`+z`), coordonnées par rapport au centre de l'emprise.
- Les fondations font 8 m et s'étendent **sous** leur niveau.
- Les connecteurs sont **à l'intérieur** de l'emprise (0 à 7 m). La ligne en sort tout droit avant de tourner ; `portFace` donne le point visible sur la face. Hauteur : convoyeur 1 m (`PORT_Y`), tuyau 1,75 m (`PIPE_Y`), sauf exceptions (conditionneur, centrale nucléaire, stations).
- **Les plans enregistrent l'index du connecteur** (`{ b, port }`) et l'identifiant du bâtiment : ne jamais réordonner, retirer ou renommer ; ajouter en fin de liste.
- `constructor` est un identifiant de bâtiment : utiliser des `Map`, pas des objets indexés par identifiant.
- `generate.ts` suppose les entrées à l'arrière et les sorties à l'avant (faux seulement pour la centrale nucléaire, jamais générée). Il en va de même de `compact.ts`. Ses tests génèrent chaque produit et chaque recette et exigent zéro problème : les relancer après tout changement du catalogue, du tracé ou des contrôles.

## Usine, étages et lignes (`workshop.ts`, `links.ts`)

- `plan.factory` : terrain, étages, `slabs` (fondations posées), `links` (éléments de liaison) et `lines`. Chaque `Production` garde ses réglages et ses `ids`, seuls éléments remplacés quand elle change. Lu par `parseFactory` ; un ancien `plan.site` devient une usine d'une ligne (`fromSite`).
- `rebuild` ne modifie pas le plan reçu et ne refait que les lignes touchées, plus un fournisseur sans départ relié (`also`). Il refait ensuite toutes les liaisons et le sol. Une impossibilité lève `GenerateError`, une liaison impossible donne une note.
- `Change.empty` vide un étage : ses lignes, ce qui y est posé à la main sur le terrain (`handmade`) et, au rez-de-chaussée, les stocks. Avec `collect`, `layMade` y remet aussitôt les conteneurs des produits des autres étages.
- Orientation : `turnFactory` pivote toute l'usine sans rien refaire et note les quarts de tour dans `factory.r`. `rebuild` remet alors le plan droit (`turnPlan`, autour de l'origine), appelle `build`, puis le retourne : terrain, `zone` et côtés des stocks sont donnés dans le sens visible, `build` ne voit que le sens droit. `route` départage les tracés égaux selon les axes : `turnPlan` écrit les virages dans `pts` quand le tracé changerait.
- Fenêtre d'une ligne (`#site`) : quatre étapes (`goStep`), bandeau de résultat toujours visible (`siteState`). `fixStep` déduit l'étape à corriger du **texte** des `GenerateError` : le revoir si un message change.
- Panneau de droite (`main.ts`) : quatre onglets (`showPane`). `followSelection` ouvre « Sélection » quand la sélection change ; mettre `stay` à vrai avant `refresh` si elle est faite depuis le panneau. Parties repliables par `fold`, actions secondaires par `showMenu` (le menu du clic droit).
- Pas de symétrie en miroir : le jeu ne sait pas retourner une machine, ses connecteurs seraient du mauvais côté.
- Liaison : le passage de sol (`Item.io`) devient un `lift` ou un `riser` de même identifiant ; `unlink` fait l'inverse. La ligne passe au-dessus des machines. `turnIn` et `turnOut` orientent chaque bout de l'ascenseur. Tous les virages sont enregistrés dans `pts`, pour que le tracé ne dépende plus du voisinage.
- `relink` fait jusqu'à 6 essais, en posant d'abord les liaisons qui ont échoué ; le nombre de recherches est borné (`EFFORT`), pas la durée. En dernier recours, il relie une partie des clients. Une liaison impossible est signalée à l'utilisateur.
- `connect` essaie `run` (un répartiteur devant chaque client), puis `tree` (chaque client se branche sur ce qui est déjà posé). Sans passage intérieur et si `factory.outside`, la liaison longe la façade, et `pierce` pose un trou mural s'il y a la place.
- Un tracé de liaison n'est accepté que s'il ne change plus quand `route` le recalcule, avec ou sans obstacles ; sinon l'affichage diffère de ce qui a été vérifié.
- `Item.over` : connecteur de trop-plein d'un `splitter-smart`, servi en dernier (`flow.ts`). Ordre de service : client servi seul, client partagé entre plusieurs départs, stock.
- Pompes (`pumps.ts`) : `placePumps`, appelé en dernier par `rebuild`, fixe une pompe sur les colonnes montantes (`Item.pump`, sur un `riser` seulement). Une machine pousse à 10 m, une pompe Mk.1 à 20 m, une Mk.2 à 50 m au-dessus d'elle-même, sans cumul (données du jeu). La hauteur visée va jusqu'aux machines de la ligne cliente. `dryPipes` donne les tuyaux sans pression suffisante.
- `placePumps` ne traite que les liaisons. À l'intérieur d'une ligne, quelques tuyaux passent à 12,75 m, soit 1 m de trop sans pompe : vu sur PlutoniumPellet, NonFissibleUranium, PlutoniumCell et PlutoniumFuelRod. Ni corrigé, ni signalé.

### Usine standard (`standard.ts`, fenêtre `#std`)

- Un produit, une origine (matières premières, lingots, ingrédients), une taille : le reste est fixé. Recettes par défaut, passages muraux, terrain multiple de 4 fondations (`MODULE`). Le résultat s'ouvre comme une nouvelle usine ; l'usine ouverte n'est pas touchée.
- `sizesOf` : jusqu'à trois tailles, celles où les machines tournent au plus près de 100 %, chaque ressource tenant si possible sur une seule ligne.
- Terrain : le plus grand d'abord (refus immédiat), puis dichotomie sur la surface et contrôle des 4 terrains juste en dessous. Suppose qu'un terrain plus grand convient toujours : observé, pas démontré.
- Étages identiques : copies exactes du premier (`stack`), sans nouvelle recherche.
- Environ 9 % des couples produit et origine sont refusés, surtout les pièces de fin de partie tout fabriquées sur place.
- Tests : `standard.test.ts`, échantillon ; `STANDARD=1` à `8` pour tous les produits (une minute environ si lancés ensemble).

### Stocks du rez-de-chaussée (`stocks.ts`)

- `factory.stocks` : un `Stock` par objet et par sens (`in`, `out`). `ids` va par trois : conteneur, passage, convoyeur. Un arrivage alimente une ligne par `avail[objet].from`, comme une autre ligne ; `apart` refuse cette liaison.
- `attach` relie d'office ce qu'une ligne fait venir de l'extérieur. Pour une ligne neuve, `useStocks` (`main.ts`) prend aussi dans le stock ce que la ligne saurait fabriquer.
- `factory.collect` : tous les produits descendent, sauf départ choisi (`goods[].door`). Les stocks `auto` sont créés et retirés par `layMade`, une fois les lignes posées. Un surplus de liquide partagé avec une autre ligne ne descend pas : une jonction ne trie pas.
- `factory.ground` : hauteur du rez-de-chaussée si elle diffère. Toujours passer par `floorY` et `heightOf`.
- Sur 138 usines d'essai de 2 à 5 étages avec un convoyeur suffisant par arrivage, 7 gardent une liaison impossible ou un léger manque. Plus d'échecs quand un arrivage est réparti sur plusieurs conteneurs.

## Implantation d'une ligne (`factory.ts`)

- `choices` vaut pour un objet dans toute la ligne, qu'il soit produit voulu ou composant ; `recipeFor` donne la recette d'un produit voulu.
- `ration` limite d'abord selon les ressources, puis `arrange` place des blocs côte à côte et coupe les chaînes trop longues ; `planFactory` réduit la production si la place manque.
- Une ressource commune à plusieurs blocs a une seule entrée tant qu'un convoyeur suffit, distribuée en hauteur au-dessus des blocs (`assemble`).
- La recherche est bornée par `EFFORT` (nombre d'éléments essayés, pas une durée : résultat reproductible). Jusqu'à une dizaine de secondes pour les pièces les plus complexes.
- Éclats de charge (+50 % chacun, 3 au plus) : `Step.boost` est le nombre permis par machine, `shardsFor(clock)` celui qui sert vraiment. `boosts` les attribue objet par objet, là où ils libèrent le plus de surface. Ils ne changent pas la consommation de ressources.
- Arrivées et départs (`site.enter`, `site.leave`) : conteneur, trou mural ou passage de sol (`PASSAGES` dans `recipes.ts`). Avec un passage, chaque apport arrive en haut de son couloir. Un trou mural est toujours sur un bord du terrain : ressources en haut ou à gauche, produits en bas (`Layout.exits`, prolongées par `assemble`) ; l'implantation n'est alors plus recalée au plus juste.
- Dimensions des passages : choisies, pas relevées dans le jeu (les noms, si).
- `layouts` rend des identifiants provisoires : `withNewIds` avant d'ajouter au plan.
- Tests : `workshop.test.ts` (usine et liaisons, contrôles communs dans `workshop-tools.ts`), `factory.test.ts`, et `factory-couples.test.ts` (échantillon ; `COUPLES=1` à `8` pour les autres).

## Blueprints du jeu (`blueprint.ts`, `desktop/pont.mjs`)

- Menu « Exporter », « Blueprint du jeu » : choix Mk.1 (32 m) ou Mk.2 (40 m), outil `frame`, puis enregistrement dans `%LOCALAPPDATA%\FactoryGame\Saved\SaveGames\blueprints\<partie>` (`.sbp` et `.sbpcfg`). Seul ce qui est affiché et tient en entier dans le cadre est pris ; fondations ignorées.
- Une page ne peut pas écrire dans AppData : le raccourci lance `node pont.mjs ouvrir`, qui sert `127.0.0.1` sur un port et avec un jeton au hasard, passés à la page par `#pont=port.jeton`. Il s'arrête 60 s après la fermeture de la fenêtre (`/vie`). La page reste sur `file://` : les usines sont dans ce stockage. Sans assistant (`lancer.bat`), la page télécharge les deux fichiers.
- Essais : `SFP_BLUEPRINTS=<dossier> node desktop/pont.mjs` affiche le `#pont=…` à ajouter à l'adresse. Ne jamais essayer dans le vrai dossier.
- Format relevé sur des blueprints et sauvegardes 1.2.6 (version 60). `VERSIONS`, `BUILD` et `SAVE` sont repris tels quels d'un vrai fichier. Après une mise à jour du jeu : `python -I tools/gen-blueprint.py "D:/SteamLibrary/steamapps/common/Satisfactory"`.
- Relevé dans les sauvegardes : les convoyeurs arrivent au centre d'un ascenseur, et les tuyaux se rejoignent au centre d'une pompe.
- Au-dessus de 100 %, la cadence est ramenée à 100 % (les éclats seraient à fournir). Les passages de mur ou de sol deviennent de simples bouts de ligne. Hypertubes et rails refusés.
- Liste des bâtiments refusés (`SKIP`) : de mémoire, pas relevée dans le jeu. Coûts des ascenseurs, tuyaux et câbles : estimés.

## Sauvegarde

`localStorage` : `sfp:index`, `sfp:current`, `sfp:plan:<id>`, `sfp:gen` (réglages du générateur), `sfp:schema` (`1` = mode schéma, sinon textures du jeu), `sfp:owner` (dernière fenêtre ouverte ; les autres se mettent en pause et n'enregistrent plus).
Trois stockages séparés : raccourci (`%LOCALAPPDATA%\PlanificateurSatisfactory\profil`), navigateur habituel, `localhost:5173`. Ils peuvent contenir de vraies usines : tester dans une usine à part, puis ne supprimer que celle-là.

## D'où viennent les données

- **Dimensions** : infobox de satisfactory.wiki.gg, sauf les stations pour camions (données du jeu, 17 × 15 m). Le jeu donne d'autres valeurs pour quelques bâtiments, comme le pressuriseur de puits ; celles du wiki ont été gardées.
- **Noms français** : `CommunityResources/Docs/fr.json` du jeu (UTF-16), dans `D:\SteamLibrary\steamapps\common\Satisfactory`. « Fonderie » = Smelter, « Fonderie avancée » = Foundry.
- **Recettes** : `node tools/gen-recipes.mjs reponse.json <chemin de fr.json>`. `reponse.json` n'est pas conservé : c'est la réponse de l'API du wiki (`action=query&prop=revisions&rvprop=content&rvslots=main&format=json`) pour `Template:DocsRecipes.json`, `DocsItems.json` et `DocsBuildings.json`, en **une seule requête** (l'API bloque après une douzaine d'appels rapprochés).
- **Connecteurs** : `MEASURED` vient des plans du jeu. `python -I tools/ports-from-game.py "D:/SteamLibrary/steamapps/common/Satisfactory"` compare le catalogue au jeu et affiche écarts et absences ; à relancer après une mise à jour du jeu ou l'ajout d'un bâtiment. `tools/ports-from-saves.py` les relève aussi dans des sauvegardes, en contrôle indépendant. L'accélérateur fait 38 × 24 m et non 24 × 38 comme sur le wiki, pour garder ses entrées à l'arrière ; son emprise réelle est de 37 × 27 m.
- **Modèles et textures** : `python -I tools/gen-textures.py "D:/SteamLibrary/steamapps/common/Satisfactory"` (20 s, demande numpy et Pillow) les extrait du jeu installé, en lecture seule. `gamefiles.py` lit les archives (décompression par la DLL du jeu), `uasset.py` les paquets, `mesh.py` et `texture.py` leur contenu. Les pièces animées ne sont pas extraites (bras du conditionneur, foret des foreuses). Les plans du jeu lus par `components` contiennent aussi la position des connecteurs de chaque bâtiment.

## État

Fait : éditeur 2D/3D, débits, générateur, usine à étages avec lignes modifiables et reliées, connecteurs exacts pour tous les bâtiments, fenêtre indépendante, textures du jeu.

- Aucune implantation générée n'a été essayée dans le jeu, ni aucun blueprint exporté.

## Pièges

- **Pas de `.exe`** : non signé, il est bloqué par le Contrôle intelligent des applications de Windows. Ne pas proposer de désactiver cette protection. D'où le raccourci vers Edge (`desktop/raccourci.ps1`).
- Le raccourci contient des chemins absolus (projet, Node, Edge) : le recréer si l'un d'eux change.
- `<title>` et icône de la fenêtre viennent de `index.html` ; l'icône du raccourci, de `desktop/icon.ico`.
