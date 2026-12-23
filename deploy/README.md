# On a server, with Docker and Caddy

An example: one container with the program, one with [Caddy](https://caddyserver.com) for HTTPS. Everything stays in one folder.

1. `make dist` builds `dist/` for Linux on amd64. Copy that folder to the server.
2. There: `cp .env.example .env`, and fill in the user, the address and the host name. The name has to lead to the server and ports 80 and 443
   have to be open, or Let's Encrypt gives no certificate.
3. `./chartwick.sh start`. The page then is at `https://<CHARTWICK_PUBLIC_HOST>`.
4. `cat data/setup-code` prints the code the page asks for once, to set the password.

| Command | |
|---|---|
| `./chartwick.sh status`, `logs` | what runs, and what it says |
| `./chartwick.sh update` | after a new `chartwick` binary was put here: builds the image and starts the program again |
| `./chartwick.sh reset-auth` | forgets the password and all sessions and prints a new setup code |
| `./chartwick.sh 2fa-off` | turns two-step sign-in off; password and sessions stay |
| `./chartwick.sh stop` | stops; `data/` stays |

`data/` is all there is to back up: password hash, sessions, layouts, watchlists, alerts, scripts. `data/push-key.pem` is a private key and is
made anew if it is missing; `data/cache` can be deleted. The network `172.30.99.0/28` in `docker-compose.yml` is only between the two
containers; if it is taken on your server, change it in all four places.

The program is made for one person. It has a password, a limit on wrong tries and secure cookies, but keep it to yourself all the same: the data
it shows are not yours to publish.
