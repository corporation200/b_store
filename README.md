# Bois AJ — site de vente de bois

Site e-commerce de vente de bois avec **inscription obligatoire**, **panier**, **formulaire de commande**, puis **redirection automatique vers un chat privé en temps réel** entre le client et le personnel de l'entreprise (livraison, frais, date, paiement).

Stack : Node.js ≥ 22.13 · Express 5 · Socket.io · SQLite (intégré à Node, aucune base à installer) · EJS.

## Parcours client

1. Le client crée son compte (nom, e-mail, téléphone, mot de passe).
2. Il remplit son panier depuis le catalogue.
3. Il remplit le formulaire de commande : contact, livraison ou retrait, ville/quartier, date souhaitée, remarques.
4. Il est **redirigé vers le chat de sa commande** : le personnel y confirme le lieu, les frais de livraison, la date et envoie les modalités de paiement officielles. Le client peut aussi y envoyer des photos (accès au terrain, etc.).
5. Il suit le statut de sa commande en direct (« Mes commandes »).

## Espace personnel (`/admin`)

- Tableau de bord, liste des commandes avec messages non lus, notifications en direct.
- Fiche commande : chat, prise en charge, statut, frais de livraison, lieu/date, paiement, historique complet.
- Produits (photos, stock, prix, quantité minimale), catégories.
- Administrateur seulement : utilisateurs (créer du personnel, changer les rôles, bloquer), paramètres (coordonnées, modalités de paiement, bandeau de sécurité).

## Mesures anti-arnaque

**Pour protéger les clients**
- Badge **« ✔ Personnel vérifié »** attribué par le serveur, impossible à imiter.
- **Messages système officiels** (récapitulatif, frais, modalités de paiement) visuellement distincts.
- Bandeau de sécurité dans le chat et page `/securite` : jamais de paiement sur un compte personnel, par carte cadeau ou crypto.
- Aucun lien cliquable dans les messages (anti-hameçonnage), HTML toujours échappé.
- Chaque chat n'est visible que par le client concerné et le personnel (photos comprises).

**Pour protéger l'entreprise**
- Compte obligatoire avec téléphone, prix toujours recalculés côté serveur, stock réservé à la commande.
- **Impossible de passer une commande en livraison sans paiement vérifié**, sauf case explicite « paiement à la livraison convenu ».
- Marquer « Payé » exige de cocher « j'ai vérifié la réception des fonds » (une capture d'écran du client ne suffit pas).
- Frais et montant verrouillés une fois la commande payée.
- **Indicateurs de risque** sur chaque commande : compte de moins de 24 h, historique d'annulations, autres comptes avec la même IP ou le même téléphone, téléphone différent du compte…
- Limite de commandes en attente par client (`MAX_PENDING_ORDERS`), limitation du nombre d'inscriptions, de connexions, de commandes et de messages.
- Blocage d'un compte en un clic (déconnexion immédiate, y compris du chat).
- Historique horodaté de toutes les actions (qui a changé quoi).
- Sécurité technique : CSRF, sessions régénérées à la connexion, mots de passe bcrypt, en-têtes de sécurité (Helmet/CSP), vérification réelle du contenu des images envoyées, champ piège anti-robots.

## Photos, vidéos et prix

- **Médias** : `public/media/photos` (21 photos) et `public/media/video` (2 vidéos), issus de Wikimedia Commons sous licences libres (CC0, CC BY, CC BY-SA, domaine public). La page **/credits** liste l'auteur et la licence de chacun : elle est **obligatoire** pour respecter ces licences, ne la supprimez pas tant que ces médias sont utilisés. Remplacez-les idéalement par vos propres photos (dépôt, camion, équipe) : rien n'inspire plus confiance.
- **Prix** : les produits de démonstration ont des prix TTC alignés sur le marché français 2025-2026 (stère de chêne ~92 €, sac de granulés 15 kg ~5,29 €, bastaing 63×175 4 m ~21,50 €…). **Ajustez-les à vos vrais tarifs** dans l'admin.
- **Avis** : uniquement des avis vérifiés (commande livrée, un avis par commande, non modifiables par l'entreprise, masquables dans `/admin/avis`).

## Lancer en local

```bash
npm install
cp .env.example .env      # puis remplir SESSION_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
# pour tester en local : NODE_ENV=development et COOKIE_SECURE=false dans .env
npm run dev
```

Ouvrir http://127.0.0.1:3000 — l'administrateur se connecte puis va sur `/admin`.
Des catégories et produits de démonstration sont créés au premier démarrage (modifiables/supprimables dans l'admin).

## Déploiement sur le VPS

Pré-requis : un nom de domaine pointant vers l'IP du VPS (enregistrement A), Nginx et Certbot.

### Option A — Docker (recommandée)

```bash
# Sur le VPS
sudo apt update && sudo apt install -y docker.io docker-compose-v2 nginx certbot python3-certbot-nginx
sudo mkdir -p /opt/bois-aj && sudo chown $USER /opt/bois-aj
# Copier le projet (depuis votre PC) :
#   rsync -av --exclude node_modules --exclude data ./ user@IP_DU_VPS:/opt/bois-aj/
cd /opt/bois-aj
cp .env.example .env
nano .env                  # SESSION_SECRET=$(openssl rand -hex 32), ADMIN_*, SITE_NAME, CURRENCY…
mkdir -p data && sudo chown 1000:1000 data
docker compose up -d --build
docker compose logs -f     # vérifier « en ligne sur http://0.0.0.0:3000 »
```

### Option B — Node + systemd

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt install -y nodejs nginx certbot python3-certbot-nginx
sudo useradd -r -s /usr/sbin/nologin boisaj
# copier le projet dans /opt/bois-aj, puis :
cd /opt/bois-aj && npm ci --omit=dev
cp .env.example .env && nano .env
sudo mkdir -p data && sudo chown -R boisaj:boisaj data
sudo cp deploy/bois-aj.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now bois-aj
sudo journalctl -u bois-aj -f
```

### Nginx + HTTPS (les deux options)

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/bois-aj
sudo nano /etc/nginx/sites-available/bois-aj      # remplacer votre-domaine.com
sudo ln -s /etc/nginx/sites-available/bois-aj /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d votre-domaine.com -d www.votre-domaine.com
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable
```

La configuration Nginx fournie gère les WebSockets nécessaires au chat.

### Sauvegardes

Toutes les données sont dans `data/` (base `bois.db` + photos). Sauvegarde quotidienne :

```bash
sudo apt install -y sqlite3
sudo crontab -e
# 0 3 * * * APP_DIR=/opt/bois-aj /opt/bois-aj/deploy/backup.sh
```

### Mise à jour du site

```bash
cd /opt/bois-aj && rsync/git pull …
docker compose up -d --build        # option A
npm ci --omit=dev && sudo systemctl restart bois-aj   # option B
```

## Configuration (`.env`)

| Variable | Rôle |
|---|---|
| `SESSION_SECRET` | Obligatoire en production (≥ 32 caractères) : `openssl rand -hex 32` |
| `COOKIE_SECURE` | `true` dès que le site est en HTTPS |
| `TRUST_PROXY` | `1` derrière Nginx (pour récupérer la vraie IP des clients) |
| `CURRENCY` / `CURRENCY_DECIMALS` | ex. `€` / `2`, ou `FCFA` / `0` |
| `MAX_PENDING_ORDERS` | Commandes en attente max par client (défaut 3) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Administrateur créé au premier démarrage |

Créer ou réinitialiser un administrateur plus tard :
```bash
npm run create-admin -- admin@domaine.com "NouveauMotDePasse" "Nom"
# Docker : docker compose exec bois-aj node --disable-warning=ExperimentalWarning scripts/create-admin.js admin@domaine.com "MotDePasse"
```

## Structure

```
server.js              point d'entrée (Express + Socket.io)
src/config.js          configuration (.env)
src/db.js              schéma SQLite, paramètres, données de démo
src/chat.js            envoi/diffusion des messages
src/socket.js          chat temps réel (contrôle d'accès, anti-flood)
src/routes/            public, auth, shop (panier/commande/chat), admin
views/                 pages EJS
public/                CSS, JS navigateur, images
deploy/                nginx, systemd, sauvegarde
```
