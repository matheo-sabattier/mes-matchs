# ⚽ Mes Matchs — ton site de tribunes, hors Muse

Un vrai site internet autonome, à la Futbology : inscriptions et comptes,
import de ton historique Futbology, ajout manuel de matchs, amitiés entre
comptes (classement, profils comparés, matchs vus ensemble) et Wrapped
par saison / année / depuis toujours, avec image à partager.

**Hébergement 100 % gratuit et durable :**

- **Render gratuit** fait tourner le site (Node.js). Limite : il s'endort
  après ~15 min sans visite, le premier chargement prend alors ~1 min.
  Son disque est éphémère, donc on n'y stocke **rien**.
- **Neon gratuit** héberge la base PostgreSQL (comptes, matchs, amitiés,
  sessions). C'est elle qui garde tes données durablement, même quand
  Render redémarre ou redéploie.

Le site choisit tout seul : si la variable `DATABASE_URL` est renseignée,
il utilise PostgreSQL (en ligne) ; sinon, SQLite local (sur ton ordinateur).

---

## 1. Tester en local (sur ton ordinateur)

Il te faut [Node.js](https://nodejs.org) version 22.5 ou plus (gratuit).

```bash
cd mes-matchs-site
npm install
node server.js
```

Puis ouvre **http://localhost:3000**. Sans `DATABASE_URL`, la base est le
fichier `data.db`, créé automatiquement. Pour repartir de zéro : arrête le
serveur (Ctrl+C), supprime `data.db`, relance.

## 2. Créer la base gratuite sur Neon

1. Crée un compte sur [neon.tech](https://neon.tech) (gratuit, connexion
   GitHub ou e-mail possible).
2. **Create project** : donne un nom (ex. `mes-matchs`), choisis une région
   européenne (ex. Frankfurt / eu-central-1) pour la rapidité.
3. Neon affiche une **connection string** du type :
   `postgresql://user:motdepasse@ep-xxxx.eu-central-1.aws.neon.tech/neondb?sslmode=require`
   Copie-la, c'est ta `DATABASE_URL`. ⚠️ Elle contient un mot de passe :
   ne la partage pas, ne la mets pas dans GitHub.
4. C'est tout : les tables sont créées automatiquement au premier démarrage
   du site, tu n'as aucun SQL à écrire.

**Limites honnêtes du gratuit Neon** (plan Free) : ~0,5 Go de stockage
(largement assez : des milliers de comptes et de matchs), un projet,
et la base se met en pause quand elle ne sert pas (réveil en quelques
secondes à la première requête). Pour ce site, c'est très confortable.

## 3. Mettre le site en ligne sur Render (gratuit)

1. Mets ce dossier sur **GitHub** (compte gratuit, « New repository »,
   puis envoie les fichiers — sans `node_modules`, sans `data.db`,
   sans `.env` ; le `.gitignore` fourni s'en occupe).
2. Crée un compte sur [render.com](https://render.com) (connexion GitHub).
3. **New → Blueprint** (ou **Web Service**) → choisis ton dépôt.
   Le fichier `render.yaml` fourni pré-remplit tout : plan **free**,
   build `npm install`, start `node server.js`.
4. Dans les variables d'environnement du service, renseigne :
   - `NODE_ENV` = `production` (déjà dans `render.yaml`)
   - `DATABASE_URL` = la connection string Neon copiée à l'étape 2
   (`PORT` est fourni automatiquement par Render.)
5. Déploie. Render te donne une adresse du type
   `mes-matchs.onrender.com` : ton site est en ligne, tes potes peuvent
   s'inscrire. Le premier chargement après une pause prend ~1 min
   (réveil du service gratuit), ensuite c'est normal.

> Ne mets **jamais** `DATABASE_URL` dans le code ou sur GitHub : uniquement
> dans les variables d'environnement Render.

## 4. Brancher ton vrai domaine en .com (plus tard, quand tu veux)

Le plan gratuit Render accepte les domaines personnalisés.

1. Achète le nom de domaine chez un registrar : [OVHcloud](https://www.ovhcloud.com)
   (français, souvent ~10-12 €/an pour un .com) ou
   [Cloudflare Registrar](https://www.cloudflare.com/products/registrar/)
   (prix coûtant, ~10 $/an). Vérifie que le nom est libre, paie, c'est à toi.
2. Dans Render : **ton service → Settings → Custom Domains** → ajoute ton
   domaine, ex. `mesmatchs.com` et `www.mesmatchs.com`.
3. Render t'affiche les enregistrements DNS à créer (souvent un `CNAME`
   pour `www` et un `A`/`ALIAS` pour le domaine nu). Recopie-les exactement
   dans la zone DNS de ton registrar (chez OVH : **Domaines → ton domaine
   → Zone DNS**).
4. Attends la propagation (de quelques minutes à quelques heures).
   Le certificat HTTPS (le cadenas) est généré automatiquement et gratuitement.

## 5. Variables d'environnement

| Variable       | Rôle                                                        | Exemple |
|----------------|-------------------------------------------------------------|---------|
| `DATABASE_URL` | Connection string PostgreSQL Neon (en ligne). Absente = SQLite local. | `postgresql://…neon.tech/neondb?sslmode=require` |
| `NODE_ENV`     | `production` en ligne (cookies sécurisés HTTPS)             | `production` |
| `PORT`         | Port du serveur (fourni par Render)                         | `3000` |
| `DB_PATH`      | Base SQLite locale uniquement (ignoré si `DATABASE_URL`)    | `./data.db` |

Voir `.env.example`.

## 6. Sauvegarde

En ligne, toutes les données vivent dans Neon : comptes, matchs, amitiés.
Neon garde un historique permettant de restaurer la base à un instant
passé (fenêtre limitée sur le plan gratuit). Pour une copie à toi :
dans Neon, **Tables / SQL Editor**, ou exporte avec `pg_dump` si tu
installes PostgreSQL en local. En local, la sauvegarde = copier `data.db`.

## 7. Ce que tu dois faire toi-même

Ce sont **tes** comptes et **ton** argent, je ne peux pas les créer à ta place :

- [ ] Créer ton compte Neon (gratuit), créer le projet, copier la connection string
- [ ] Créer ton compte GitHub (gratuit) et y déposer ce dossier
- [ ] Créer ton compte Render (gratuit), connecter le dépôt, coller `DATABASE_URL`
- [ ] (Plus tard) Acheter ton domaine .com (~10-15 €/an) et recopier les DNS
- [ ] Créer ton compte sur ton propre site et importer ton export Futbology
- [ ] Envoyer l'adresse à tes potes pour qu'ils s'inscrivent 🎉

## 8. Import Futbology, mode d'emploi

Dans l'app Futbology : **Stats → Tous mes matchs → Exporter** (tu reçois le
fichier par e-mail). Sur ton site : **Ajouter → Importer depuis Futbology**,
dépose le fichier ou colle son contenu, clique **Aperçu** (les doublons sont
signalés et ignorés), puis **Importer**. Tu peux réimporter plus tard sans
risque : seuls les nouveaux matchs s'ajoutent.

## Structure du projet

```
mes-matchs-site/
├── server.js        # serveur + API + base (SQLite local / PostgreSQL en ligne)
├── public/
│   └── index.html   # l'interface (design nuit de stade, mobile + desktop)
├── package.json     # une seule dépendance : pg (client PostgreSQL)
├── render.yaml      # config de déploiement Render gratuit
├── .env.example
└── README.md        # ce guide
```
