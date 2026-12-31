<p align="center">
  <img src="docs/assets/logo.svg" width="320" alt="Veeam Backup & Replication → Telegram" />
</p>

<h1 align="center">Veeam Telegram Monitor</h1>

<p align="center"><strong>Your backups, reported to the team chat before anybody has to ask.</strong></p>

<p align="center">
  <a href="https://github.com/MuratFaizulla/veeam-monit/actions/workflows/test.yml" target="_blank"><img src="https://github.com/MuratFaizulla/veeam-monit/actions/workflows/test.yml/badge.svg" alt="CI" /></a>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-1.0.0-00B336.svg" alt="Version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache-2.0" /></a>
  <img src="https://img.shields.io/badge/Veeam_B%26R-REST_API_1.1_%7C_1.2-00B336?logo=veeam&logoColor=white" alt="Veeam B&R REST API" />
  <img src="https://img.shields.io/badge/Telegram-Bot_API-26A5E4?logo=telegram&logoColor=white" alt="Telegram Bot API" />
  <img src="https://img.shields.io/badge/Node.js-22-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 22" />
  <img src="https://img.shields.io/badge/NestJS-10-E0234E?logo=nestjs&logoColor=white" alt="NestJS 10" />
  <img src="https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white" alt="Docker Compose" />
</p>

<p align="center">
  <a href="#about">About</a> ·
  <a href="#why-this-bot">Why this bot</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/overview-dark.png" />
    <img src="docs/assets/screenshots/overview-light.png" width="820" alt="A Telegram forum group kept by the bot: one topic per subject on the left, an alert about a failed job on the right" />
  </picture>
</p>

## About

Veeam Telegram Monitor is a bot for teams that run [Veeam Backup & Replication](https://www.veeam.com/). It reads Veeam's REST API and keeps a Telegram group informed: it alerts when a job fails or recovers, when a repository runs short of space and when somebody restores a machine out of a backup, and it keeps **live topics**, messages it edits in place, that show what is running now, what is scheduled next and which jobs lack fresh restore points.

The bot is read-only: it never starts, stops or changes anything in Veeam. It needs no public address, because it pulls its updates from Telegram, and it runs as a single Docker container next to your backup server.

> [!NOTE]
> The bot speaks Russian: its messages, buttons and command help are in Russian. The code, its comments and all the documentation are in English.

## Why this bot

Veeam can already email a report per job session, and its console shows every session. What a team on call actually needs is different:

- **One message per problem, not per attempt.** By default Veeam retries a failed job three times, so one bad night looks like four failures. The bot counts them as one run, says whether Veeam will try again and when, and follows the run to its end in one more message: recovered, or failed for good.
- **"Success" is not the same as "protected".** A job can report success and still leave a machine without a fresh restore point, or skip the Full it was scheduled for. The bot judges restore points per machine, against each job's own rhythm: a nightly job two days stale has missed two backups; a weekly one has not.
- **The answer is in the chat the team already reads.** Live topics replace "can somebody open the console and check?", and `/job` answers a question about one job in seconds, including what held its last run back.
- **A restore is somebody waiting on a machine.** It belongs to no job, so Veeam's job reports never mention it, and the first anybody hears of a restore that failed is the person who started it. The bot says when every restore starts and how it ended, with Veeam's reason when it failed.
- **Several Veeam servers, one place.** Alerts come from all of them; the live topics show the one selected in the menu.

## Features

- 🚨 **Alerts** for failed, warning and recovered jobs, listing the machines that did not make it and Veeam's reason for each.
- 🔁 **Veeam's retries count as one run.** An alert says whether Veeam will try again and when, and the run is followed to its end in one more message rather than one per attempt.
- 📌 **Seven live topics**: monitor health, running jobs, upcoming runs, speed, repositories, protection, and backups left behind by deleted jobs.
- 🛡 **Protection is judged by restore points, per machine**, against each job's own rhythm and its Full schedule, not by a bare "Success".
- ♻️ **Restores**: when somebody restores an entire VM, runs an Instant Recovery or a Quick Migration, pulls files out of a point (Windows or Linux), restores into Cloud Director or fails a replica over and back, the chat hears when it starts and when it ends — from which repository, under which name, onto which host and datastore, how much, how fast and how long it took. A failed restore is a critical alert with Veeam's reason; one canceled by hand is not.

  <details>
  <summary>What a restore says in the chat</summary>

  ```text
  ℹ️ Restore finished: ops-db-01
  Kind         Entire VM restore
  Started      today at 12:38
  Took         4 min
  From         REPO_SSD_01
  Restored as  ops-db-01_restoretest
  Host         esx01.example.com
  Datastore    DS_RESTORE_01
  Size         320 GB
  Speed        241 MB/s [hotadd]

  🔴 Restore failed: ops-app-02
  Kind         File-level restore (Linux)
  Took         12 min
  From         REPO_7K_03
  Failed to mount restore point.
  ```

  A failed restore goes to 🚨 Alerts in the default `single` routing, and the rest to «♻️ Restores»; in `kind` routing all of them go there. While it runs, ▶️ Running now shows it with its percent. More in [Telegram](docs/telegram.md#restores).
  </details>
- 🗄 **Veeam's own configuration backup**, what a lost backup server is rebuilt from: a warning when it failed, went out of date or is not made at all.
- ⚡ **What held a run back.** A job's card shows the bottleneck Veeam reported (Source, Proxy, Network, Target), the transport mode of every disk (NBD, HotAdd…), the proxies and the repository gateway used, and the machines that took longest.
- 💻 **The VMs under backup, a server or all of them**: a PDF and an Excel of every VM, its job, its newest restore point and how its last run went; the VMs two jobs keep; and the old chains on the disk nothing adds to any more, with where in Veeam to delete each kind.
- 📄 **Four more PDF reports, asked for in the chat**: a job's last 30 days, with a verdict, every run, its machines and what to do, then every session as Veeam prints it; a job's restore points, five weeks a machine to a row, with missed Fulls, the chains and what they take up on disk; every repository of every server, with backups no job owns, how many jobs write at once hour by hour, and where a new job fits; and one server's month as a calendar, every night as it went or is planned, every job by the day and by the hour, and what runs past the window.
- ⏳ **A report says how far it has got while it is made.** The message «⏳ Готовлю …» is edited step by step — which servers are read, a count within a step («файлы бэкапов — 120 из 310»), a bar of 🟩⬜, the time gone and the time it took last time — and ends «✅ Готово … за 18 с» with the file under it. The VM report waits for less the second time: what a server never answered, old chains' sizes and the other servers' readings are kept for a while.
- ⌨️ **Commands and a menu** under the input field: digest, a job's card, the reports, a server's calendar, its VMs.
- 🖥 **Several Veeam servers in one bot**. A server outside the domain can sign in with an account of its own.
- 🔒 **Safe by default**: pinned Veeam certificates, a read-only account, an unprivileged container, and a bot that answers only its own groups.

## How it works

```mermaid
flowchart LR
    V["Veeam Backup & Replication<br/>REST API :9419"] -- "HTTPS, read only<br/>every minute" --> B["Veeam Telegram Monitor<br/>one Docker container"]
    B -- "alerts" --> A["🚨 Alerts · 🟢 Recovered"]
    B -- "restores: started, finished, failed" --> R["♻️ Restores"]
    B -- "edited in place" --> L["Live topics<br/>🩺 ▶️ 📅 📈 💾 🛡"]
    G["General<br/>menu and commands"] -- "/job · /points · /repos · /calendar · /vms · /restores · /digest" --> B
    B -- "PDF reports" --> G
```

Every minute the bot asks each Veeam server for its jobs, its repositories and the sessions of the last day, where it finds the restores somebody started, and the selected server for the sessions in progress; once an hour it scans every restore point of the selected server. Alerts go to their topic once per run; the live topics are rewritten in place. What the bot must remember across restarts (last results, runs Veeam is still retrying, the IDs of its messages) is kept in one JSON file. More in [docs/architecture.md](docs/architecture.md).

## Screenshots

<sub>Rendered by the bot's own code from an invented estate: every job, machine and server name is made up. <code>npm run screenshots</code> draws them again.</sub>

<p align="center">
  <strong>Live topics: running now, protection, repositories</strong><br />
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/live-dark.png" />
    <img src="docs/assets/screenshots/live-light.png" width="900" alt="Three live topics: two jobs running with their progress, the jobs that need attention — one three days without a backup, one past a scheduled Full — and the repositories, the fullest in red" />
  </picture>
</p>

<table>
  <tr>
    <th>⚡ <code>/job</code>: a job's card and what held its last run back</th>
    <th>⌨️ The menu under the input field</th>
  </tr>
  <tr>
    <td valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/job-dark.png" />
        <img src="docs/assets/screenshots/job-light.png" width="420" alt="The card of one job: last result, the speed of the last run with its bottleneck, settings, machines, restore points and recent runs, with the buttons for its points and its PDF report" />
      </picture>
    </td>
    <td valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/menu-dark.png" />
        <img src="docs/assets/screenshots/menu-light.png" width="420" alt="The bot's menu message in General and the keyboard of commands under the input field" />
      </picture>
    </td>
  </tr>
</table>

<p align="center">
  <strong>📄 A job's report: «Отчёт PDF» under its card</strong><br />
  <img src="docs/assets/screenshots/report-job.png" width="520" alt="The first page of a job's PDF report, in the look of Veeam's User Guide: the green band with Veeam's logo, the job, the verdict, five numbers, a month of runs as bars and what to do" />
</p>

<table>
  <tr>
    <th>🗂 <code>/points</code>: a job's restore points</th>
    <th>💾 <code>/repos</code>: every repository</th>
  </tr>
  <tr>
    <td valign="top"><img src="docs/assets/screenshots/report-points.png" width="420" alt="The first page of a job's points report: a missed Full, five numbers, and five weeks of points a machine to a row — a Full violet, an increment green, the missed Full hatched red" /></td>
    <td valign="top"><img src="docs/assets/screenshots/report-repositories.png" width="420" alt="The cover of the repository report: which repository needs action today, every repository with its free space, what to do first and where a new job fits on each site" /></td>
  </tr>
</table>

<p align="center">
  <strong>📅 <code>/calendar</code>: one server's month</strong><br />
  <img src="docs/assets/screenshots/report-calendar.png" width="720" alt="The cover of the calendar report: the server and the month, the verdict, five numbers — jobs, runs by result, the share that went well, Fulls, runs past 07:00 — what to look at first and what starts tonight" />
</p>

<p align="center">
  <strong>💻 <code>/vms</code>: the VMs a server backs up, with an Excel beside it</strong><br />
  <img src="docs/assets/screenshots/report-vms.png" width="720" alt="The cover of the VM report: the server, the verdict, five numbers — VMs, their size, the share with a point on time, the ones without a fresh point, the ones not on a schedule — what to look at first, and the VMs by vCenter and by repository" />
</p>

## Requirements

- **Docker with Compose**, or Node.js 22+ and npm.
- Network access to the Veeam Backup & Replication REST API, usually port `9419`. REST API 1.1 and 1.2 are both supported; the bot finds out which one a server speaks.
- A dedicated, read-only Veeam account. The recommended role is **Veeam Backup Viewer**.
- A bot created with [@BotFather](https://t.me/BotFather) and a **supergroup with topics enabled (a forum)**. Make the bot an administrator with **Manage topics** so it can create the topics it needs.

## Getting started

```bash
git clone https://github.com/MuratFaizulla/veeam-monit.git
cd veeam-monit
cp .env.example .env            # Veeam servers, the read-only account, bot token, group id
docker compose up -d --build
docker compose logs -f
```

The minimum `.env`:

```dotenv
VEEAM_SERVERS=https://veeam01.example.com:9419
VEEAM_MONITOR_USERNAME=svc-veeam-monitor
VEEAM_MONITOR_PASSWORD=...
TELEGRAM_BOT_TOKEN=...
TELEGRAM_CHAT_IDS=-1001234567890
TELEGRAM_ADMIN_KEY=...        # at least 32 characters: openssl rand -hex 32
```

To learn the group's id, start the bot with `TELEGRAM_CHAT_IDS` empty and send `/chatid` in the group. Veeam ships with a self-signed certificate: pin it with `VEEAM_TLS_CERTS` rather than turning verification off. Within a minute of a successful start the live topics appear in the group and the menu in General, and `GET http://localhost:3000/api/health` says whether each Veeam server is reachable.

Rather not build? Every release is published as an image, `ghcr.io/muratfaizulla/veeam-monit`, for amd64 and arm64; set `MONITOR_IMAGE` in `.env` and see [docs/getting-started.md](docs/getting-started.md).

> [!CAUTION]
> Run **one instance** per bot token. Two instances take Telegram updates from each other (`409 Conflict`) and send every alert twice.

**A server with no internet access** (no npm registry, no Docker Hub) cannot build the image. Build it on a machine that can and ship it ready with `deploy/offline.sh user@host`; see [docs/getting-started.md](docs/getting-started.md).

## Commands

| Command | What it does |
| --- | --- |
| `/status` | Whether Veeam answers and the monitor account signs in |
| `/servers` | The Veeam servers and their state; choose the one the live topics show |
| `/digest` | Every job of the selected server, and which ones are not fine |
| `/job <name>` | One job's card: last result and reason, runs, schedule, settings, what held the last run back. «📄 Отчёт PDF» under it sends the job's last 30 days as a PDF |
| `/points <name>` | One job's restore points as a PDF: 🛡's verdict, five weeks a machine to a row, errors, what to do, chains and sizes |
| `/repos [name]` | Every repository of every server as a PDF, or one: free space, backups no job owns, load hour by hour, what to do and where a new job fits |
| `/calendar [server]` | One server's month of jobs as a PDF: every night as it went or is planned, every job by the day and by the hour, what runs past 07:00, the machines by vCenter and the proxies. Without a name, the selected server |
| `/restores [server]` | The restores of the last 30 days as a PDF, on every server or on one: what was restored, when, from where to where, how long it took and how it ended, with Veeam's reason for each that failed and whether it was brought back later. |
| `/vms [server\|все]` | The VMs a server backs up as a PDF and an Excel: each VM's job, newest point and last result, the VMs two jobs keep, the jobs switched off, and the old chains on the disk with where to delete them. `все` puts every server in one file |
| `/check` | Poll Veeam now |
| `/topics` | The forum topics the bot knows |
| `/clear` | Empty General of the last two days, then put the menu back |
| `/menu`, `/help` | The menu under the input field; this list |

A report is answered at once with «⏳ Готовлю …», and that message shows its steps until the file is sent: see [docs/commands.md](docs/commands.md#while-a-report-is-made). A name can be typed in part and in any case: `/job kingston db` finds `OPS_Veeam_DB_Kingston`. Most of them are keys of the menu under the input field too; `/check` is a button under the bot's answers.

## Documentation

- Requirements, first run, running on a server: [docs/getting-started.md](docs/getting-started.md)
- Every setting and its default: [docs/configuration.md](docs/configuration.md)
- Commands, the menu and the reports: [docs/commands.md](docs/commands.md)
- Topics, Veeam's retries and live messages: [docs/telegram.md](docs/telegram.md)
- HTTP API and Swagger: [docs/http-api.md](docs/http-api.md)
- How the code is organised, CI and releases: [docs/architecture.md](docs/architecture.md)
- Common problems and what to do: [docs/troubleshooting.md](docs/troubleshooting.md)
- The domain language the code is written in: [CONTEXT.md](CONTEXT.md)

## Development

```bash
npm ci
npm test            # builds the service and runs the tests against the compiled code
npm run start:dev
npm run screenshots # draws this README's pictures again, with Chrome or Chromium
```

CI runs the tests and starts the Docker image on every push and pull request; a tag `vX.Y.Z` publishes the image and a GitHub release. How to cut one is in [docs/architecture.md](docs/architecture.md#development). What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

## Get involved

- Found a bug, or missing something? [Open an issue](https://github.com/MuratFaizulla/veeam-monit/issues/new/choose); the form asks for what usually explains it. [Troubleshooting](docs/troubleshooting.md) may already have the answer.
- Pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) explains how the code is laid out, how it is tested and what a change needs.
- Use only invented names and documentation addresses (`example.com`, `192.0.2.0/24`) in code, tests and issues, never those of a real installation.

## Security

The bot only reads from Veeam and only answers its own groups and their members; it leaves any other group it is added to. Veeam certificates are pinned by their SHA-256 fingerprint, so the password is only ever sent to a verified server. When Veeam refuses the password, the bot waits instead of retrying every minute, so it does not lock the account out. Keys shorter than 32 characters are refused, the container runs unprivileged on a read-only file system, and its port is published on the host's loopback only.

Please report vulnerabilities privately, not in Issues. [SECURITY.md](SECURITY.md) says how, and what to do if a secret leaks.

## Author

[Murat Faizulla](https://github.com/MuratFaizulla)

## License

Veeam Telegram Monitor is licensed under the [Apache License 2.0](LICENSE).

<sub>Veeam and Veeam Backup & Replication are trademarks of Veeam Software; this project is not affiliated with Veeam Software. Icons by <a href="https://simpleicons.org">Simple Icons</a> (CC0).</sub>
