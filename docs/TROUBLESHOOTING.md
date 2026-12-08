# Troubleshooting

Common issues and how to fix them. If your problem is not listed here,
[open an issue](https://github.com/OmniRise/LinkBreeze/issues).

---

## Docker Desktop not running (Windows)

**Symptom:** `failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine`

Docker Desktop has not started yet. Open it from the Start menu. Wait for the
whale icon in the system tray to turn green (30 to 60 seconds on first boot).
Then run your command again.

If the whale never turns green: open Docker Desktop, then Settings. Make sure
the WSL2 backend is on.

---

## PowerShell command syntax errors

**Symptom:** `Missing expression after unary operator '--'`

PowerShell does not support `\` for line continuation. That is bash syntax.
Run the `docker run` command as one line (recommended):

```powershell
docker run -d --name linkbreeze --restart unless-stopped -p 3000:3000 -v linkbreeze-data:/app/data docker.io/omnirise/linkbreeze:latest
```

Or use backticks `` ` `` for multi-line commands:

```powershell
docker run -d `
  --name linkbreeze `
  --restart unless-stopped `
  -p 3000:3000 `
  -v linkbreeze-data:/app/data `
  docker.io/omnirise/linkbreeze:latest
```

---

## Forgot a password or username

LinkBreeze is self-hosted. There is no email reset flow, because there is no
email server. An instance can have several accounts (one owner plus admins
and members). Pick one of these methods.

First, find your container name. It is not always `linkbreeze`. Compose
projects and platforms such as TrueNAS use different names:

```bash
docker ps --format '{{.Names}}\t{{.Image}}' | grep -i linkbreeze
```

If you run it with docker compose, `docker compose ps` from the compose
folder also works. Replace `<container>` in the commands below with that name.

### Option A - Reset one password hash (keeps all data)

```bash
# Replace "admin" with the username. Replace "newpassword" with the new password.
docker exec -it <container> node -e "
  const Database = require('better-sqlite3');
  const { hash } = require('@node-rs/argon2');
  const db = new Database('/app/data/linkbreeze.db');
  hash('newpassword', { memoryCost: 19456, timeCost: 2, parallelism: 1 }).then((h) => {
    db.prepare('UPDATE users SET password_hash = ? WHERE username = ?').run(h, 'admin');
    console.log('Password updated successfully');
  });
"
```

The command updates one account. Other accounts keep their passwords.
Passwords use Argon2id. An old bcrypt hash still verifies. The app upgrades
it to Argon2id at the next successful login.

Extra fixes for special cases:

- **Account disabled:** an admin can disable accounts. Re-enable with
  `db.prepare("UPDATE users SET status = 'active' WHERE username = ?").run('admin')`.
- **Two-factor lockout:** if you also lost the authenticator device, clear
  2FA for that account with
  `db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE username = ?').run('admin')`.
  Then sign in with the password only.
- **Lost username:** list all accounts first:

```bash
docker exec -it <container> node -e "
  const db = new (require('better-sqlite3'))('/app/data/linkbreeze.db');
  console.log(db.prepare('SELECT username, role, status FROM users').all());
"
```

- **New member account:** owners do not need the database for this. Open
  Admin → Accounts and send a single-use invite link.

### Option B - Delete the volume and run setup again (loses all data)

```bash
docker stop <container> && docker rm <container>
docker volume rm linkbreeze-data
# Run the docker run command again. The setup wizard will appear.
```

### Option C - Running without Docker

```bash
sqlite3 data/linkbreeze.db "DELETE FROM users;"
npm run dev   # Open the app. The setup wizard appears.
```

---

## Port 3000 already in use

**Symptom:** `EADDRINUSE: address already in use 0.0.0.0:3000`

Stop the other process, or map a different host port:

```bash
docker run -d --name linkbreeze -p 8080:3000 -v linkbreeze-data:/app/data docker.io/omnirise/linkbreeze:latest
```

---

## Database is locked or corrupted

Stop the container, back up the database file, then start it again:

```bash
docker stop linkbreeze
cp ./data/linkbreeze.db ./data/linkbreeze.db.bak
docker start linkbreeze
```

If it still fails to start, delete the database and run setup again:

```bash
docker stop linkbreeze && docker rm linkbreeze
docker volume rm linkbreeze-data
# Run the docker run command again.
```

---

## Analytics not tracking

1. Check that the public page loads at `http://localhost:3000/your-slug`.
2. Open browser DevTools, then the Network tab. Look for a `POST /api/track`
   call.
3. If it returns 429, you hit the rate limit (60 requests per minute per IP).
4. If retention is set to a low number, old data was pruned automatically.

---

## Changes not showing on the public page

The public page uses caching. If a change from the admin panel does not show
on the public page, do a hard refresh: `Ctrl+Shift+R` (or `Cmd+Shift+R` on
Mac). In Docker, restart the container after any environment variable change.

---

## Updating LinkBreeze

### Automatic update check

Every instance polls `https://linkbreeze.omnirise.dev/latest-version.json`
once every 24 hours. When a new version exists, the dashboard shows an
update banner and the Settings → Data tab shows installed and latest
versions. No user data leaves your instance. The poll only reads a static
file. Updates never run on their own; you decide when to update.

### One-shot update script

The project website serves an update script. It pulls the new image, backs
up your data, and recreates the container:

```bash
curl -fsSL https://linkbreeze.omnirise.dev/update.sh | sh
```

### Docker compose

```bash
docker compose pull && docker compose up -d
```

### What happens to my data on an update?

**Nothing destructive.** LinkBreeze uses Drizzle ORM migrations. They run
automatically at container startup. When you pull a new image and restart:

1. The app checks for pending schema migrations.
2. It applies them forward-only.
3. Your links, settings, analytics, and themes stay intact.

You never run `drizzle-kit migrate` manually in Docker. If a migration
fails, the old database stays untouched and the container logs show the
error.

### Running without Docker

```bash
git pull
npm install
npx drizzle-kit migrate   # Apply new migrations.
npm run build && npm start
```

---

## How slugs work

Your public page lives at `/<slug>`. The default slug is `u`.

- **Change the slug:** go to Settings → Page URL. The slug allows letters,
  numbers, hyphens, and underscores. Maximum 64 characters.
- **After a change:** the old slug returns a 404 at once. There are no
  redirects. Update any links or QR codes that point to the old URL.
- **Reserved paths:** these paths belong to the app and cannot be slugs:
  `/login`, `/setup`, `/invite`, `/dashboard`, `/links`, `/settings`,
  `/profile`, `/theme`, `/domains`, `/pages`, `/accounts`, `/audit`, `/api`,
  `/sitemap.xml`, and `/robots.txt`.
- **QR codes:** QR codes use the current slug. After a slug change, download
  a new QR code from the admin panel.

## Custom domains not working

Full setup guide: [docs/custom-domains.md](custom-domains.md).

### Domain shows 404 or the wrong site

1. **DNS:** the domain needs an `A`/`AAAA` record (or `CNAME`) that points
   to the machine running LinkBreeze. Check with `dig jane.com` or the
   **Check DNS** button in Admin → Domains.
2. **Reverse proxy:** every bound host must route to the LinkBreeze
   container. The proxy must pass the original host through
   (`proxy_set_header Host $host;` in nginx). If the proxy sends its own
   `server_name` instead of the visitor's host, host routing cannot match.
3. **Binding:** the domain must exist in Admin → Domains. A binding shows
   **Pending** until its first real request arrives. Visit the domain once,
   or press **Activate now** to test before DNS propagates.

### TLS / certificate errors

LinkBreeze never terminates TLS. The reverse proxy does. You need a wildcard
certificate (for example `*.example.com`) or per-domain certificates. Caddy
automates this (see `docs/custom-domains.md` for a working config). With
nginx, use certbot's DNS-01 challenge for wildcards.

### Admin, login, or setup returns 404 on my domain

That is the **admin host lock**. It works as designed. Admin surfaces answer
only on the primary host. That host comes from Admin → Domains → Routing
policy, or from the `LINKBREEZE_PRIMARY_HOST` environment variable (env
wins). Visit your primary host to log in. To disable the lock, set Admin
host lock to **Off**. That is not recommended for public deployments.

### www.jane.com does not work

By default, `www.<bound-domain>` redirects to the bound domain. If it does
not, bind `www.jane.com` explicitly in Admin → Domains, or check that your
DNS record and reverse proxy cover the `www` subdomain. You can change the
behavior in Routing policy → www handling.

### The same page is reachable at /slug and the domain

With the default canonical strategy (**301**), slug URLs on the primary
host redirect to the domain automatically. If your edge proxy cannot make
301s, switch the canonical strategy to **Canonical tag only**. The page
then emits a `<link rel="canonical">` that points to the domain root.

## SSO (OIDC) sign-in not working

LinkBreeze SSO talks to any standard OpenID Connect provider (Authentik,
Keycloak, Authelia, Pocket ID and others) through discovery. No per-provider
configuration is needed.

**Setup checklist:**

1. In your identity provider, register a confidential client (authorization
   code flow + PKCE) with redirect URI
   `https://YOUR-LINKBREEZE-HOST/api/auth/oidc/callback`.
2. Set the client secret as the `OIDC_CLIENT_SECRET` environment variable on
   the LinkBreeze container, then restart it. The secret is never entered in
   the admin UI. Settings are exported verbatim into backup files.
3. In LinkBreeze, open **Settings → Security → Single sign-on**. Fill in the
   issuer URL (for example
   `https://idp.example.com/application/o/linkbreeze`) and the client ID.
   LinkBreeze fetches `/.well-known/openid-configuration` from that issuer.

**Common failures:**

- The login page shows no SSO button. The issuer or client ID is empty, or
  `OIDC_CLIENT_SECRET` is not set. All three are required.
- "Could not reach the discovery document". The issuer URL is wrong, or the
  LinkBreeze container cannot reach the identity provider (check egress and
  DNS). Production issuers must be **https**. `http://localhost` issuers
  work only for local development instances.
- Login redirects back with an error at once. The redirect URI registered at
  the provider must match
  `https://YOUR-HOST/api/auth/oidc/callback` byte-for-byte (scheme, host,
  path). Behind a proxy that rewrites `Host`, set
  `LINKBREEZE_TRUST_X_FORWARDED_HOST=true`. Do this only behind a proxy you
  control that overwrites the header.
- "This SSO identity is already linked to another account". The identity
  provider account is bound to a different LinkBreeze user. Unbind it there
  or use that account.
- JIT accounts do not appear. JIT provisioning is off (Settings → Security),
  or an admin disabled the account after creation. Disabled accounts cannot
  sign in through SSO either.
- Locked out with SSO-only mode? Set the mode back to "SSO alongside
  password sign-in", or clear the `oidcMode` key in the `settings` table of
  `data/linkbreeze.db`. Then sign in with the local admin account.
