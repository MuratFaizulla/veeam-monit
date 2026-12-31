# Telegram: topics, retries, live messages

[← README](../README.md) · [Documentation](README.md)

## Connecting

By default the bot uses **long polling**, so it needs no public address. When `TELEGRAM_WEBHOOK_URL` is set, the bot registers the webhook `<TELEGRAM_WEBHOOK_URL>/api/telegram/webhook`. That needs a public HTTPS address and `TELEGRAM_WEBHOOK_SECRET`, which Telegram sends in the `X-Telegram-Bot-Api-Secret-Token` header.

## Where alerts land

With the default `TELEGRAM_ROUTING_MODE=single`:

| Event | Topic |
| --- | --- |
| An error or a warning | 🚨 Alerts |
| A recovery | 🟢 Recovered |
| A restore that started, ended well or was canceled | ♻️ Restores |
| Any other informational event | General |

The other modes: `severity` gives a topic per severity, `kind` a topic per category, `job` a topic per job. The live topics stay separate in every mode. With `TELEGRAM_CREATE_TOPICS=false` the bot uses only the topics it knows and writes everything else to General.

For explicit rules, copy [telegram-routes.example.json](../telegram-routes.example.json), put its path in `TELEGRAM_ROUTES_FILE` and reload it with `POST /api/telegram/routes/reload`. Rules are checked top to bottom, and the first match wins.

## Veeam's retries

Veeam retries a failed job in a new session, so one bad night looks like three or four failures. The bot counts them as **one run**: two sessions are one run when the newer one started within the retry window after the earlier one ended (the job's `awaitMinutes` pause plus an allowance for the length of the attempt itself).

Alerts are written in English; the live topics stay in Russian. An alert opens with the job, which attempt it was and how it ended, as Veeam's console names the session: `OPS_SQL_Nightly — failed`, `OPS_SQL_Nightly (retry 1) — succeeded`, `OPS_SQL_Nightly (Full, retry 3) — failed, no more retries`. «Full» is said when most machines of the run took a Full, which Veeam reports in the task sessions (REST API 1.2; a 1.1 server does not say). Under it are the job type, when the attempt started and how long it ran, then each machine that went wrong with Veeam's reason, and the machines that did not.

The last line says what happens next:

| Text | When |
| --- | --- |
| `🔁 Veeam will retry ≈ today at 03:54 (retry 1).` | attempts are left and the pause has not passed yet |
| `🔁 Retry 1 is running now.` | the next attempt has started |
| `⛔ No more retries. Next scheduled run: today at 22:00.` | the attempts are used up, or the pause passed with no new one |
| `⏭ Next scheduled run: today at 22:00.` | Veeam does not retry the job, or its retry policy could not be read |

Veeam retries only the runs it started itself, so for jobs that are started by hand or disabled in Veeam the bot neither promises a retry nor waits for one.

**How the bot follows a retry**

- The bot reports a failure after the first attempt and then follows the run. Failed retries in between stay silent. A retry that succeeds sends `(retry N) — succeeded` to Recovered; when the attempts run out, one `(retry N) — failed, no more retries`.
- Until the next attempt starts, following a run makes no requests to Veeam.
- While a retry runs, Veeam reports the result `none`. The bot does **not** write it over the result it knows: `none` means "I don't know right now". Otherwise a recovery would never come.
- The run being followed is kept in `data/telegram-state.json`, so restarting the bot between attempts does not lose the last message.
- The list of machines under an alert comes from the session's tasks (REST API 1.2) or from its log (1.1). Up to five machines of each kind are shown, the rest are counted. Veeam's internal lines (connection parameters with the user name, agent traces) are cut out.

## Restores

A restore belongs to no job, so the job alerts never see one. The bot reads the sessions of the last day on every server, every cycle, and says of each restore:

- **when it starts**: «Restore started», its kind and the repository it is read from;
- **when it ends**: «Restore finished», «Restore finished with warnings», «Restore failed» or «Restore canceled», with how long it took, the name it was given, the host and datastore it went to, its size and speed. A failed one is critical and carries Veeam's reason from its log; one canceled by hand is not an alarm.

The kinds: entire VM restore, Instant Recovery (and of a disk), Quick Migration, file-level restore (Windows and Linux), a backup published via mount, a file share restore, a Cloud Director VM or vApp restore, an Entra ID restore, and a replica's failover, planned or permanent failover, failback and their undo and commit.

Where they go: in `single` mode, a failure to 🚨 Alerts and the rest to «♻️ Restores» (`TELEGRAM_TOPIC_RESTORES`); in `kind` mode, all of them to «♻️ Restores».

While a restore runs, ▶️ Running now shows it above the jobs — its percent as Veeam gives it, when it started and its kind — for the selected server, like the rest of that topic. A rule in the routes file can send `"kind": "restore"` anywhere.

After a restart the bot says nothing of the restores it finds already there: a restore that began and ended while it was down is in Veeam's history, not in the chat.

## The configuration backup

Veeam's configuration backup is what a lost backup server is rebuilt from: its jobs, repositories and passwords. Every half hour the bot reads the last ten runs of it on every server and warns when:

- its latest run failed: at once, with the reason from the run's log and when the last good one was made;
- the last good one is older than `TELEGRAM_CONFIG_BACKUP_DAYS` days, 2 by default: its schedule was turned off, say;
- Veeam keeps no run of it at all.

The warning comes once a day while it lasts. Once the backup is fine again, the next problem is said at once.

A run that ended with a warning counts as made. When its log says the backup is not encrypted, it is a warning of its own, once a week: Veeam then leaves the passwords and certificates out, and a lost server has them all entered again by hand. A newer Veeam does not make an unencrypted backup at all, and its run fails every day with «Cannot create configuration backup without encryption enabled». Either way, encryption is turned on where the backup is set.

Why a run failed or warned is written in its log only, so the bot reads the log of the latest run when it did not succeed. 🩺 says when the last good one was made («Копия конфигурации: сегодня в 10:00», configuration backup: today at 10:00); with several servers, only under a server whose backup is in trouble.

The runs are read from the sessions, which the Backup Viewer role may read. The backup's settings, `/configBackup`, and the licence, `/license`, are open to the Backup Administrator role only, so the bot does not read them. `TELEGRAM_CONFIG_BACKUP_DAYS=0` turns the check off.

## Live messages

Telegram lets a bot edit and delete its message for about two days **from when it was sent**, however many times it was edited since. So a live message is replaced with a new one after 36 hours, while the old one can still be deleted. If a topic already has frozen messages older than two days, delete them by hand: the bot cannot.

- **A deleted message or topic** is brought back by the bot itself: on the next cycle if its content changes, and no later than `TELEGRAM_LIVE_REFRESH_MIN` minutes (5 by default) otherwise. The 🚨 Alerts topic comes back with the next alert; the history of a deleted topic goes with it.
- **A one-off Telegram failure** (429, 5xx, a dropped connection, or a proxy's error page where Telegram's answer should be) is no reason to post a new message: the old one stays, the bot edits it again on the next cycle and logs `was not refreshed, kept for the next cycle`. An old message such a failure kept from being deleted is deleted on a later cycle. After a 429 the bot leaves that chat alone for as long as Telegram asked, edits and deletions included, not only new messages.
- **🛡 Protection** lists the jobs that need somebody, two lines each, the worst first: what is wrong («нет бэкапа 3 дня», «нет ни одной точки», «3 неудачных запуска подряд», «пропущен Full 03.10»), and under it the facts to check it by — the newest point as a day and a minute, how often the job runs, how many runs it missed. 🔴 somebody should look today (no point at all, or twice past the deadline), 🟠 this week, 🟡 a scheduled Full not taken while backups go on. A job is late past its own interval times `TELEGRAM_PROTECTION_OVERDUE_FACTOR`, never sooner than `TELEGRAM_PROTECTION_STALE_DAYS`. The rest are counted; `/points` says everything about one job, and opens with the same two lines 🛡 would give it. It used to be two topics, 🛡 and 🗂 Restore points; the bot deletes the messages it left in 🗂, and the empty topic can be deleted by hand.
- **A topic of several messages** (🛡, when its list does not fit in one) is numbered («· 1/3», «· 2/3»…). When one of its messages is posted again, the ones after it are posted again too, so the order in the topic does not turn upside down.
- **💾 Repositories** opens with where space is running out («🔴 Репозитории: 1 почти заполнен, 1 заполняется»), then gives each repository one line, by name (BKP01, BKP02 and on, Default last): how full it is, a bar, and how much is free. 🔴 from 90% in use, 🟠 from 80%, 🟢 below. When they do not all fit in one message, the ones left out are ones that are fine.
- **Auto-delete** in the group must be **longer than 36 hours**, or a live message disappears before it is replaced. Keep in mind that it deletes live messages and alerts alike, so the 🚨 Alerts topic becomes a sliding window.

## Several Veeam servers

Servers are listed in `VEEAM_SERVERS`, comma-separated, and share one account. A server outside the domain, where the shared account is unknown, gets one of its own with `VEEAM_MONITOR_USERNAME_<NAME>` and `VEEAM_MONITOR_PASSWORD_<NAME>` (see [configuration](configuration.md#veeam)).

- **Alerts** come from every server into the same topics. With more than one server, the title starts with the server's name: `BAAS · Files — failed`. The daily digest comes for each server.
- **The live topics, `/digest` and `/job`** show the selected server: the first in the list until somebody picks another with «🖥 Серверы» or `/servers`. The choice is shared by the whole group and survives a restart.
- 🩺 is about every server: its first line counts the ones that are fine («🟡 4 из 5 серверов в порядке»), a server in trouble comes first with the reason in Veeam's or the network's words, the selected one is 🔵 and leads the servers that are fine (in trouble it stays 🔴: trouble matters more), and the IP addresses of all of them are listed together under the list. The last line says when the message was written and how often the servers are checked.
- **Load.** Every cycle asks each server for its availability, job states, repositories and the sessions of the last day (for the restores), and every half hour for its configuration backup. The restore point scan and the sessions in progress are read from the selected server only; after a switch the first refresh can take up to a minute.
- **A new server** is only remembered on its first cycle: jobs that had already failed on it do not come as alerts. The same goes for a renamed server.
