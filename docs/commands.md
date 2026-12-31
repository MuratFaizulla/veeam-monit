# Commands and the menu

[← README](../README.md) · [Documentation](README.md)

## Commands

| Command | What it does |
| --- | --- |
| `/status` | Whether Veeam can be reached, sign-in, the number of jobs, the time of the last check. `/chatid` is the same plus the chat's ID. |
| `/menu` | Shows the menu under the input field if it has gone. `/start` does the same. |
| `/servers` | Veeam servers and their state; a button picks the server for the live topics, `/digest`, `/job` and `/points`. |
| `/check` | Poll Veeam now, unless a cycle is already running. At most once every 30 seconds. |
| `/digest` | A summary of all jobs and a list of the ones with problems. Jobs disabled in Veeam are counted on a line of their own. |
| `/job part of a name` | A job's card: last result, runs, schedule, settings, restore points, which machines failed, and ⚡ the speed of the last run: how much was read and in how long, the bottleneck (Source, Proxy, Network, Target) and what it means, the disk transport mode (NBD, HotAdd), the proxies, the repository gateway and the machines that took longest. |
| `/points part of a name` | A job's restore points as a PDF — see [the Points report](#the-points-report). Without a name: buttons for the jobs 🛡 lists, the worst first. |
| `/repos`, `/repos part of a name` | The Repository report as a PDF, of every server at once. A cover with what needs action now, what to do first and where a new job fits on each site; every repository as a card; which server attaches which repository, and the settings that do not add up (a repository named after a share it does not point at, one share attached twice to one server). Then each repository: how full it is and how much of that is backups no job owns, how many jobs write at once hour by hour over the week, every job on a 24-hour chart with its usual and longest run, errors and bottleneck, and what to do — down to which starts to move where so the whole run stays in the 18:00–07:00 window. With a name, that repository's pages alone. |
| `/calendar`, `/calendar part of a name` | One server's month of jobs as a PDF — see [the Calendar report](#the-calendar-report). Without a name, the selected server. |
| `/restores`, `/restores part of a name` | The restores of the last 30 days as a PDF, on every server or on one: how each ended, where it came from and went, and the failed ones nobody brought back. |
| `/vms`, `/vms part of a name`, `/vms все` | The VMs a server backs up as a PDF and an Excel — see [the VM report](#the-vm-report). Without a name, the selected server; «все» (all) puts every server in one file. |
| `/topics` | The forum topics the bot knows. |
| `/clear` | Clears General: deletes everything said there in the last 48 hours and posts a fresh menu. Leaves the topics alone. |
| `/help` | Help. |

In a forum group the commands work only in **General**; the bot ignores them in other topics. `/digest` and `/job` read Veeam when asked. `/points` reads the list of jobs, the job's configuration, its backup files (one request per backup) and the machines of its newest failed attempts (up to eight) when asked, and takes the points from the last scan (hourly). For ⚡, `/job` reads the log of the last run and the logs of up to 30 of its slowest machines, five at a time; when there were more, the card says how many machines it judges by.

`/repos` reads every server, whichever is selected — a share is attached to several of them: the repositories, every job's configuration, the sessions of the last `REPORT_DAYS` days, the log of each job's two newest finished runs, what is running, and the files of every backup. That is a few hundred requests, six at a time per server, and a minute or two. So the bot first says at once that the report is coming («⏳ Готовлю отчёт: BKP03»: preparing the report), keeps that message saying how far it has got — how many servers are read, and where each one still being read has got («veeam01ast01: файлы бэкапов — 120 из 310»: backup files, 120 of 310) — then sends the PDF and says «✅ Готово … за N с» (done in N s); meanwhile the chat shows the bot sending a file, and the bot answers other commands. A name that matches no repository is answered at once, with the names there are. The reading is kept for 30 minutes, so `/repos bkp03` after `/repos` asks Veeam nothing and takes seconds. One PDF is printed at a time. A server that does not answer is said on the cover, and its repositories show their space and nothing else. The PDF is printed by the headless Chromium in the image (`REPORT_BROWSER`).

## The Job report

Under every job card, beside «🔄 Обновить», «🗂 Точки» and «📊 Сводка», is «📄 Отчёт PDF» (report as a PDF): that job's last 30 days — one page that says how the job stands, then every session the way Veeam's own session report prints them, so it reads like the report people already get from Veeam.

**The first page**, in the look of Veeam's own report — a header coloured by how the job stands, grey section bars, ruled tables, Veeam's green, yellow and red. The header has the job, its kind, machines, repository, schedule, retries, retention and periodic Full; under it the verdict, which opens with what 🛡 says of the job when it needs somebody, in 🛡's words («Нет бэкапа 5 дней», no backup for 5 days). «Сводка» (summary): runs that went well, failed, still going and missed; the newest restore point and how far back it goes, as `/points` has them from the last restore point scan — until the scan has read the server, the page says «Точки восстановления ещё не прочитаны.» (restore points not read yet) and claims nothing of them; the usual run and the longest; machines a run of the month saved, and those none did («Не сохранены», not saved); the size on disk. A replica is told by its runs — machines replicated, the last good run and what it sent — since its points are on the target host, where the bot does not read. Then every run of the month as a bar where it started, its height how long it took on a scale of 10 minutes, an hour, 6 hours, a day and 3 days, so a twenty-minute run and a three-day one both read; a cross where a scheduled start did not come. Beside it the three most urgent things to do; under it the machines, worst first, each by run with its last error; and who else wrote to the same repository during the newest run — a replica among them, which keeps its metadata there — or, when nobody did, Veeam's newest errors.

What to do names what it can: exclude NSX service machines Veeam cannot snapshot (`vShield_SVM`), find in vCenter a machine the job names that no run took on (deleted, renamed or made again with a new ID), check DNS on the proxy, check the network to an address Veeam could not reach, widen the backup window that stopped a run, move the start or check vCenter when the first attempt times out and the retry passes, free space before the next Full when three such Fulls would not fit, spread the start when five or more jobs write at once, and find out why a scheduled start did not come — Veeam does not start a job while its previous run is still going. A run still going counts for neither side: «all runs failed» is about the runs that ended.

**The sessions after it**, on pages of their own:

- **A block a session, newest first.** Its header is coloured by the result — green Success, yellow Warning, red Error, blue while it is still going — and says the job's kind and name, «(Full)» when most machines took a Full and «(Retry N)» for Veeam's retries — none for a job started by hand, which Veeam does not retry, and the first page does not count the start after its failure as a retry either — the job's description, and how many machines were processed.
- **Its numbers**, in Veeam's three rows: machines succeeded, warned and failed; start, end with «(+N)» for each whole day since the session started, as Veeam counts it, duration; total size, data read, transferred; backup size, dedupe and compression of the files it wrote — for a replica, which writes none, what a good session sent and nothing for a failed one, as Veeam says it. Beside them is what Veeam said about the session.
- **Details**: every machine in the order Veeam took it on, with its status, start and end, size, read, transferred, duration, and what its log says went wrong, each line once.

The sessions' labels are Veeam's, in English; the first page and the caption under the file are in Russian. What Veeam wrote is printed as it wrote it, but for the connection parameters it repeats after an error, which name the service account: those are cut from every line, as they are from the alerts and the job card.

Pressing the button is answered at once with «⏳ Готовлю отчёт по заданию … Читаю запуски и машины за 30 дней» (preparing the job report, reading the runs and machines of 30 days) and the PDF follows in about ten seconds; the bot answers other commands meanwhile. Which jobs write to which repository is the slowest thing it reads, so it is asked beside the job's month rather than after it and kept for half an hour for each server: the first report of a server takes longer than the next, and opening a job's card begins that read, so that the button under it finds it done. It reads the job's sessions of the month and the machines of the newest 60 of them, the log of each machine that did not end in a success (up to 150), the logs of the newest six finished sessions, the repository, the job's backups and their files, and the other jobs that write to the repository — a replica's own settings read for it, the only place it names the repository — with their sessions around the newest run: a few dozen requests to the job's own server, six at a time, a few hundred for a big job that fails every night. A server whose REST API is 1.1 has no task sessions: there a session's machines are what its log says of each, how it ended and why, without times or sizes. A session whose machines Veeam did not give says they were not read; on the first page a machine none of the read runs took on is «нет сведений» (no information) rather than never saved, and «Прочитано не всё: …» (not everything was read) says what was not. A backup size is known while the session's files are still on disk; before the oldest one it is «—». The restore points are not read again: they, the chain on disk — a day a Full when most of its run's points are, as `/points` says it — and the verdict are the last scan's.

## The Points report

One job's restore points as a PDF, on A4 pages upright: what `/points name` sends, and a key of the «🗂 Точки» menu, the «🗂 Точки» button under a job card and «🔄 Обновить» under the report itself. It is answered at once with «⏳ Готовлю PDF по точкам OPS_Exchange — несколько секунд.» (preparing the points PDF, a few seconds), and the PDF follows with «🔄 Обновить» (refresh) and «📋 Карточка» (the job card) under it. The caption says the essentials, so the file need not be opened: what 🛡 says of the job, the newest point and how far back it goes, the next scheduled Full, and the server, the period and when it was read.

- **The head**: the job, its repository, machines, schedule, periodic Full and retention; how it stands — «Норма», «Внимание», «Критично» — and what 🛡 says of it, in 🛡's words.
- **Five numbers**: the newest point and whether every machine has it; how many moments each machine can be rolled back to, and to when; the current chain («Full 10.10 + 11») and the next scheduled Full — or, for a job in trouble, its last Full and how many machines fail; what the job takes up on disk, and how much data that is.
- **The last five weeks**, a machine to a row and a day to a cell: Full, increment, «Full не выполнен» (a red outline on the day a scheduled Full was not taken), «Запуск упал» (red: the machine's own run failed that day — a point the scan set aside because that machine failed, or what Veeam said of it in one of the job's newest failed attempts; a run Veeam marks failed for one machine of fifteen is not red for the other fourteen), «Удалено по хранению» (before the oldest point retention kept), «Нет данных» (nothing — as today until its run writes). The column on the right is how many points each machine has, red when it has fewer than the job. A job of more machines than the first page holds goes on over further pages, the days' header on each.
- **The machines' errors**, grouped by what Veeam said, the newest first: two, and how many more there are.
- **What to do**, three at most, each from a fact: a machine failing now, by what Veeam said; machines the job ran past without a point or an error; why the job writes nothing when no machine says; «Запустить Active Full вручную» (run an Active Full by hand) for a missed Full; and, for information, a machine a run saved again, and retention holding more points than it keeps because Veeam deletes a chain only whole. With nothing to do it says «Ничего делать не нужно» and when the next Full is due.
- **The chains on disk**: the five weeks as a bar, a chain to a stretch of it, the missed Full marked; each chain's increments, data and size on disk, when the oldest goes, and a typical increment.

The points are the last scan's, judged as 🛡 judges them — the same verdict, the same depth, the same chain as the Job report. Until the first scan has read the server, and for a replica, whose points are kept on the target host, there is nothing to draw: the bot says why at once and sends no file. Names and Veeam's words are printed without the connection parameters Veeam repeats after an error, as everywhere.

## The Calendar report

One server's jobs over the current month as a PDF, on A4 pages lying down: what `/calendar` sends for the selected server, and `/calendar part of a name` for another. It is answered at once with «⏳ Готовлю календарь заданий veeam01 — это 10–30 секунд.» (preparing the job calendar), and the PDF follows; a name that matches no server is answered at once with the names there are. The caption says the verdict and the three things to look at first.

- **The cover**: the verdict; jobs, runs of the month by result, the share that went well, the Fulls written and still planned, the runs that went on past 07:00; what to look at first — nights a job failed in a row, a job that goes on past the window, days the schedule asked for a run and none started, jobs that start together and wait for a proxy or a repository, the night with the most Fulls, and the free stretch of the night where a new job fits; and what starts tonight, with its usual end. When more starts tonight than the cover holds, a page of its own lists every one.
- **The month as a wall calendar**: every past night as it went — how many runs succeeded, warned and failed, and the ones that failed, warned or wrote a Full by name — and every night to come as planned, with its Fulls.
- **Every job against every day**: the result of each day's run — Full in violet, increment in green — a missed run hatched red, the days to come as planned, and the share of runs that went well.
- **One night, noon to noon**: each job's usual start and length, its longest run, the part that goes past 07:00, its run on a night with a Full, and its usual wait for a proxy or a repository; then how many jobs run at once on an ordinary night and on the night with the most Fulls, and the stretches with nothing running.
- **Machines, vCenters and proxies**: how many machines the jobs keep restore points of, each once; the vCenters and how many jobs and machines each has; the proxies with their transport mode, their slots and the jobs pinned to them; how many machines run at once at the busiest moment of an ordinary night against the proxies' slots, with a note when there are more machines than slots. Then every job under the vCenter of the machines it names, the most machines first: its start, machines, what it names (machines, folders, clusters, tags), proxies and repository. Jobs that name no vCenter — copies, agents — follow on their own.
- **Every job's schedule**: type, machines, schedule, Fulls, repository, retention, usual and longest length, usual end, wait, the share of runs that went well, the next start.

A run is a session and Veeam's retries of it, as everywhere. A run far longer than the job usually goes — four times as long and four hours longer, a hung one mostly — is left out of the longest and counted beside it. Which runs wrote a Full is read from the restore points still kept; for the others, the first run of a day the job owes a Full. How long a job usually goes and its longest run are the month's own; the month before is used only for a job that has not run in it yet. The bot reads the jobs, their configurations, the repositories, the sessions from a month before the month shown, the restore points, the backups and the proxies: seven requests, kept for nothing. A list it may not read — the proxies, say — leaves its part of the report empty, and the rest is printed.

## While a report is made

Every report that takes more than a moment — `/vms`, `/repos`, `/calendar`, the 📄 report under a job card and `/points` — is answered at once with «⏳ Готовлю …» (preparing …), and that message is edited as the report is made: its steps marked ✅ done, ⏳ under way or ▫️ to come, a count within a step where there is one («— 4 из 7»: 4 of 7), a bar of ten squares (🟩 done, ⬜ to come), how long it has been going and how long the same report took last time. The steps, and the counts, are what is known: nobody can say beforehand how long Veeam takes to answer, so there is no percentage. Once the files are sent, the message says «✅ Готово: … — за 18 с» (done, in 18 s); a report that could not be made says «❌ Не получилось» (did not work), with why in the message below. It is edited at most every four seconds, and every eight when nothing moved: a group takes some twenty messages a minute. Telegram edits no message a keyboard came under, so a key's main menu comes with the file instead.

## The VM report

Every machine a server backs up, as a PDF on A4 pages lying down and the same rows as an Excel beside it: what `/vms` sends for the selected server, `/vms part of a name` for another and `/vms все` (all) for every server in one file, and the keys «💻 ВМ под бэкапом» (VMs under backup) of the «📄 Отчёт» menu. It is answered at once with «⏳ Готовлю список ВМ под бэкапом …» (preparing the list of VMs under backup), and that message is kept saying how far the report has got until the files are sent: its steps ticked off — the server's jobs, runs and points («как прошли последние запуски — 40 из 107»: how the last runs went, 40 of 107), the other servers, the old chains' sizes, the files — a bar of ten cells, how long it has been going and how long it took last time. Once the files are sent it says «✅ Готово: … — за 18 с» (done, in 18 s), or «❌ Не получилось» (did not work) with why below. Telegram edits no message a keyboard came under, so a key's main menu comes with the PDF instead.

Every server is read, whichever the report is about: the others for whose each old chain is. What is learnt is kept so the next report waits for less. The server the report is about is read afresh every time; the others are taken as read if a report read them in the last ten minutes. An old chain's size is taken for a day once read: it does not grow. A server whose list of job settings did not answer in 20 seconds has its jobs read one by one for the next six hours, and a job whose settings did not answer in 10 seconds is not asked again for six hours — srv-vbr-alm-dc's list, and three of its switched-off replicas, made every report that read them wait a minute. Such a job is still said as not read. One server takes some 10–15 seconds, every server some 30 the first time and less after.

- **The cover**: the server's name and the address the bot reaches it at, or every server with its address; the verdict; five numbers — VMs, their used size, the share with a point on time, the ones without a fresh point, the ones run by hand or kept by a replica or a copy; what to look at first; how many VMs each vCenter has and which repositories they are written to.
- **Every VM**, by vCenter (by server first, for every server): its job, the job's kind, repository, schedule and retention, its newest restore point, how many points it has, its size and how it stands — «свежая» (fresh), «точка старая» (the point is late) or «предупреждение» (warning), «нет точки» (no point) or «ошибка» (error), «вручную» (by hand), a replica or a copy. A VM is the job's newest run's machine or one the job names by itself; a VM in an Org VDC, a vApp or a folder says what holds it.
- **What to look at**: the VMs without a fresh point with when the job last ran and what Veeam said of the machine; the VMs two scheduled backups keep; the jobs switched off with their VMs and their description.
- **Old chains on the disk**, last: the backups nothing adds to any more on any server — the job deleted, an old chain of a job that writes a newer one, a job switched off, a VM taken out of a live job whose points are still in its chain — each with its repository, VMs, points and their dates, how long it has not grown, its size, the servers that list it, and where in Veeam each kind is deleted. Nothing is deleted by the bot and nothing is called safe to delete: some chains are kept on purpose, and the job's description says so.

A VM stands by its own result in the job's newest run, then by its newest point: a point older than that run, or than the last start the schedule asked for at least twelve hours before, is late. An old chain is one no enabled job on any server writes: a chain another server writes, imported here under the same name and with the same newest point, is that server's and is left out; so is one that grew in the last 14 days under an old name, and a switched-off job's chain that grew after its last run, which another server carries on. A server on REST API 1.1 does not list a backup's files; an old chain's size is read from another server that sees the same share, and is left unknown where none does.

While a report triggered by a button is made — «📄 Отчёт PDF» under a job card, «🗂 Точки» and «🔄 Обновить» under a job's points — that button is disabled and says «⏳ Готовлю…» (preparing), so a second press cannot ask for it again; it comes back once the file is sent, or once making it failed. A restart in between leaves it disabled: «🔄 Обновить» on the card, or `/job`, gives a fresh one.

## Rich messages

The summary, every alert and the job card are sent as rich messages (Bot API 10.1), laid out as the first page of a PDF report is:

- **the title** with its colour — 🔴, 🟡, 🟢 — and under it the verdict in a word, «Критично» (critical), «Внимание» (attention), «Норма» (fine), with the facts that place it: what kind of job, how many objects, how long it ran;
- **the verdict in a sentence**, set off with a bar beside it as the report's is: the summary's «Критично: 2 задания с ошибкой, 1 с предупреждением», a card's reason the last run went wrong, an alert's «Veeam will retry ≈ 03:54»;
- **sections** under headings — «Коротко» (in short) and the others — with ruled tables;
- **a footer**: «Veeam Backup & Replication», what the message is, and when, in the reader's own zone.

The colour is in the title because the title is what a notification shows. A rich message has no colours of its own, so the PDF's coloured verdict is the bar and the 🔴🟡🟢 the plain messages already use.

**The summary**, `/digest`, «📊 Сводка» and the daily one: the verdict, the figures in a table, and the jobs that are not well in a second table, each with the day it last ran. The jobs Veeam has no next run for are in a block folded under «Следующего запуска нет — N» (no next run), opened with a tap. At most 200 jobs are listed, and the rest are counted.

**An alert**: the job and how it ended in the title, the kind of job, when it started and how long it ran under it, what happens next set off — Veeam's retry, or that there are no more — and the machines in a table with what Veeam said of each, the failed first; twenty of each kind are listed, and the rest counted. The alerts about servers, repositories and the configuration backup have their figures in a table. Alerts stay in English.

**A job card**: the job and its result in the title, what it is under it, then set off whether it runs now and how far it has got, or why the last run went wrong and how many runs in a row failed. «Коротко» (in short): the last run, how long it took, the next run and the points. Then what did not go through, machine by machine; how fast the last run went; the last runs, the reason under each one that went wrong; the restore points. The settings and the machines are folded, opened with a tap.

Where Telegram refuses a rich message — a Bot API server older than 10.1 — the plain message is sent instead, as before; the log says why. `TELEGRAM_RICH_MESSAGES=false` always sends the plain one. The live topics stay plain text for now.

## Answers for one

A button pressed in General is answered so that only whoever pressed it sees the answer: a job's card, the summary, the status, «⏳ Уже запрошено» (already asked). The rest of the group sees nothing, and `/clear` has nothing to remove. Telegram shows such a message to that person alone and may drop it after a while, or when the app restarts; pressing the button again brings it back.

Said to everybody, as before: every report and the «⏳ Готовлю …» message before it, since the team reads a report; an answer that changes the menu under the input field, since the keyboard is the chat's; a typed command; and any answer Telegram would not take for one person — it is sent to everybody instead. `TELEGRAM_EPHEMERAL_ANSWERS=false` says every answer to everybody.

## The menu under the input field

The keys are labelled in Russian; the English meaning is in brackets.

| Key | What it does |
| --- | --- |
| 🖥 Серверы (Servers) | The list of servers; the keyboard turns into the server buttons and «⬅️ На главную» (back to the main menu). Pressing one selects that server. |
| 📄 Отчёт (Report) | Which report: the keyboard turns into «💻 ВМ под бэкапом» (VMs under backup), «🗃 Репозитории» (repositories), «♻️ Восстановления» (restores: the PDF of every server at once) and «⬅️ На главную». The first offers a «💻 AST» key per server, the selected one first, and «💻 Все серверы» (every server): pressing one is `/vms` for it. The second is the repositories by site, with their free space: «📚 Все репозитории» (every repository), a «🗄 BKP03» key per repository and «⬅️ На главную»; pressing one is `/repos` for it. |
| 📅 Календарь (Calendar) | Every server, the selected one first; the keyboard turns into a «📅 AST» button per server and «⬅️ На главную». Pressing one is `/calendar` for that server: «⏳ Готовлю календарь заданий…», then the PDF; the main menu comes back |
| 📊 Сводка (Digest) | The same as `/digest` |
| 📦 Задание (Job) | Every job of the selected server to pick from, so nobody has to type a name: the keyboard turns into a key per job marked 🔴 failed, 🟡 warning, ▶️ running, 🟢 fine, ⚪ never run or ⏸ switched off — the ones not in order first, then by name — 50 to a page with «➡️ Дальше» (next) and «⬅️ Назад» (back), and «⬅️ На главную». Pressing a job opens its card; the keyboard stays, so the next job is one press away. `/job` typed without a name still offers the failing jobs as buttons under the message |
| 🗂 Точки (Points) | Every job of the selected server to pick from, by what 🛡 says of it: the keyboard turns into a key per job, «🗂» and 🛡's mark before its name — 🔴, 🟠, 🟡 first in 🛡's order, then 🟢 fine, then ⚪ the jobs nobody expects points from (switched off, or started by hand; every job while the points are not read yet) — 50 to a page with «🗂 ➡️ Дальше» (next) and «🗂 ⬅️ Назад» (back), and «⬅️ На главную». Pressing a job sends [its points as a PDF](#the-points-report); the keyboard stays, so the next job is one press away. `/points` typed without a name still offers the jobs 🛡 lists as buttons under the message |
| 🩺 Статус (Status) | The same as `/status` |
| 📑 Темы (Topics) | The same as `/topics` |
| 🧹 Очистить (Clear) | First asks «Очистить General?» (clear General?); the «🧹 Да, очистить» (yes, clear) button under the question does the clearing. A typed `/clear` clears at once |
| 🤖 Помощь (Help) | The same as `/help` |

A key of the points menu, and of its pages, begins with «🗂»: that is how the bot tells it from a key of the job menu, which is marked by the same coloured dots. The menu lives in the «Меню Veeam Monitor» message in General. The bot checks it every `TELEGRAM_LIVE_REFRESH_MIN` minutes and posts it again if it was deleted. The server, report, job and points menus change the keyboard only for the person who pressed. The bot sees a pressed key because it is an administrator of the group; otherwise privacy mode has to be turned off in BotFather.

## What `/clear` does

- Deletes everything the bot saw in General: commands, key presses, people's messages, its own answers, the menu and events. Last, it posts a fresh menu with a summary.
- Only messages younger than 48 hours can be deleted, and only those the bot saw itself. Delete older ones by hand.
- Other people's messages are deleted only if the bot has the administrator right to delete messages. Otherwise the summary says how many messages could not be deleted.
- When Telegram does not answer at that moment (a dropped connection, a 429), the messages it could not delete are deleted a little later by themselves, and the summary says how many are left for then («2 удалю чуть позже», I will delete 2 a little later).
- `/clear` leaves the topics with alerts and live messages alone: they are a record of events.

## Who can talk to the bot

Anybody can find the bot by its name, write to it or add it to their own group. So:

| Who | What they get |
| --- | --- |
| A group in `TELEGRAM_CHAT_IDS` | Everything: alerts, live topics, commands, the menu |
| A private chat with a member of such a group | The menu and commands. Alerts do not go there. Membership is checked with Telegram and remembered for 10 minutes. |
| Any other group | Nothing: the bot leaves it by itself |
| Any other private chat | Nothing, not even a refusal |

While `TELEGRAM_CHAT_IDS` is empty, the bot answers in any chat only to `/chatid`, `/start` and `/status`, and only with that chat's ID, with no Veeam data.
