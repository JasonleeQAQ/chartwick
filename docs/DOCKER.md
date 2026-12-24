# With Docker

From a clone; it needs Docker with Compose, nothing else.

```bash
git clone https://github.com/mjykxz17/chartwick.git
cd chartwick
docker compose up -d --build
docker compose exec chartwick cat /data/setup-code   # the page asks for it once, to set your password
```

Then open <http://127.0.0.1:8787>. The setup code is not written to the log, only to that file, and the file goes away once the password is set.

| | |
|---|---|
| Another port | `CHARTWICK_PORT=9000` in a file `.env` beside `compose.yaml` |
| Without logos from outside | `CHARTWICK_LOGOS=false` in `.env` |
| Revenue by segment of US companies | `CHARTWICK_SEC_CONTACT=` and an address of yours in `.env`; the SEC is told it with each request for a report |
| What it says | `docker compose logs -f` |
| A newer version | `git pull`, then `docker compose up -d --build` |
| Forgotten password | `docker compose stop`, `docker compose run --rm chartwick -reset-auth` (prints a new setup code), `docker compose start` |
| Stop | `docker compose down`; the data stay. With `-v` **they are deleted** |

The program runs as user 10001, not as root, with a file system it cannot write to. Everything it keeps is in the volume `chartwick_data`:
password hash, sessions, layouts, watchlists, alerts and scripts. To copy it out:

```bash
docker compose stop
docker compose cp chartwick:/data ./chartwick-backup
docker compose start
```

The copy holds the password hash and a private key: keep it to yourself.

## Settings

In `.env` beside `compose.yaml`, followed by `docker compose up -d`. All of these are off at first; [DATA-SOURCES.md](DATA-SOURCES.md) says why.

| Setting | What it turns on |
|---|---|
| `CHARTWICK_NEWS=true` | papers on the news page and in alerts on news, headlines in the details of a symbol |
| `CHARTWICK_KEEP_MINUTES=true` | bars of a minute of your watchlists, fetched and kept day by day |
| `CHARTWICK_SEC_CONTACT=` an address of yours | revenue by segment of US companies |
| `CHARTWICK_COIN_METRICS=true`, `CHARTWICK_DEFILLAMA=true` | on-chain figures of coins |

## From another device: HTTPS

The port is open on 127.0.0.1 only, so nobody else reaches it, and signing in works over plain HTTP. **Do not simply open the port to the
network**: password and session would go over the line in the clear. Two ways:

- **A tunnel**, if you can reach the machine with SSH: `ssh -L 8787:127.0.0.1:8787 you@server`, then <http://127.0.0.1:8787> on your side.
- **A reverse proxy with a certificate** on the same machine, for example [Caddy](https://caddyserver.com) with these lines:

  ```
  chart.example.com {
  	reverse_proxy 127.0.0.1:8787
  }
  ```

  and in `.env` beside `compose.yaml`, followed by `docker compose up -d`:

  ```
  CHARTWICK_SECURE_COOKIES=true
  CHARTWICK_PUBLIC_ORIGIN=https://chart.example.com
  ```

  From then on it can be used only under that address. All wrong tries at the password count together there, as the program does not see
  who is behind the proxy.

[deploy/](../deploy/README.md) has an example with both in containers, where the program is told which proxy to trust.
