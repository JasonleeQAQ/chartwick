# Security

## Reporting a hole

Please report it privately: on the page of this repository under **Security → Report a vulnerability**
([direct link](https://github.com/mjykxz17/chartwick/security/advisories/new)). Only the maintainer sees it. Please do not open a public issue.

Helpful: the version (`chartwick -version`), how it is run (behind which proxy, with which options), the steps, and what somebody could do with it.
One person looks after this in spare time; there is no promised time for an answer and no reward.

## Supported version

Only the newest release gets repairs.

## What it is made for

One user, with a password, on their own machine or behind HTTPS. It is not made as a public service or for several users who do not trust
each other. By default it listens on 127.0.0.1 only. `-dev` and `CHARTWICK_SECURE_COOKIES=false` allow signing in without HTTPS and are for your own
machine only. How to reach it from elsewhere: [docs/DOCKER.md](docs/DOCKER.md) and [deploy/](deploy/README.md).
