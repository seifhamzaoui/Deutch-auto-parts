# Deutsch Auto Parts

Logiciel de gestion commerciale local, multi-postes, sans Internet obligatoire.

| Dossier | Rôle |
|---|---|
| `apps/server` | API NestJS, schéma de la base, gestion de PostgreSQL |
| `apps/web` | Interface React, commune aux PC et aux téléphones |
| `apps/desktop` | Logiciel Windows (Electron), inclut le serveur et PostgreSQL |

## Commandes

Prérequis de développement : Windows et Node.js 24.

- `npm install` : installe les dépendances
- `npm run dev` : serveur sur http://localhost:3000, interface rechargée à chaud sur http://localhost:5173
- `npm test` : tests de l'API sur une base temporaire
- `npm run dist` : crée l'installateur dans `apps/desktop/release`
- `npm run test:bundle` : mêmes tests sur le serveur livré dans l'installateur

Les données de développement sont dans `.data` ; celles du PC serveur dans `C:\ProgramData\DeutschAutoParts`.

## Modifier la base

Modifier `apps/server/prisma/schema.prisma`, puis ajouter un dossier `prisma/migrations/0002_nom/migration.sql`.
Ne jamais modifier une migration déjà livrée : le serveur refuserait de démarrer.

## Publier une mise à jour

1. Augmenter `version` dans `apps/desktop/package.json` et `apps/server/package.json`, puis `npm install` et commit.
2. Pousser le tag : `git tag v0.3.0 && git push origin main v0.3.0`.

GitHub Actions lance les tests, crée l'installateur et publie la release. Les PC installés la détectent ensuite seuls.
Le dépôt indiqué dans `apps/desktop/electron-builder.yml` doit rester public.

## Reprendre les données de l'ancien logiciel

`npm run convert -- "data files/db.mdb"` produit `deutsch-donnees.dapimport` (à choisir dans Paramètres → Importer des données) et `deutsch-a-verifier.txt`. L'import remplace les données commerciales ; il peut être refait avec une base Access plus récente.
